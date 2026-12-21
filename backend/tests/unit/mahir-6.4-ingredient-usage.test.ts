import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { dishName } from '../../src/inventory/application/stock-report-service.js';
import { STOCK_MOVEMENT_TYPES } from '../../src/inventory/domain/stock.js';
import { ingredientUsageQuerySchema, ingredientWhereUsedQuerySchema } from '../../src/inventory/domain/stock-reports.js';
import { STOCK_REPORT_TYPES, USAGE_COLUMN_TYPES } from '../../src/inventory/persistence/pg-stock-report-repository.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/* Mahir 6.4 (docs/engineering/mahir-6.4-ingredient-usage-contract.md U-1, U-3, U-9, 3). */
const ITEM = 'e0a8f673-2a55-4c83-8831-a6c4b6358245';
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

function appFor(auth: AuthContext) {
  const unused = new Proxy({}, { get: () => vi.fn() });
  const app = buildApp({
    repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
    supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
    stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
    stockTransferRepository: unused as never, recipeRepository: unused as never,
    authProvider: async () => auth,
  });
  apps.push(app);
  return app;
}
const withCodes = (codes: string[]): AuthContext =>
  ({ userId: 'user-1', role: 'STORE_KEEPER', branchId: 'branch-main', permissions: new Set(codes) }) as AuthContext;

describe('Ingredient usage columns (U-3)', () => {
  it('every ledger type is in exactly one column, so Bacha / kami = closing − opening; the same types as 6.2', () => {
    const types = Object.values(USAGE_COLUMN_TYPES).flatMap(column => column.types as readonly string[]);
    expect([...types].sort()).toEqual([...STOCK_MOVEMENT_TYPES].sort());
    expect(new Set(types).size).toBe(types.length);
    expect([...types].sort()).toEqual([...STOCK_REPORT_TYPES].sort());
    // Aaya and ginti as they are; laga and zaya shown as a plus.
    expect(Object.fromEntries(Object.entries(USAGE_COLUMN_TYPES).map(([column, { sign }]) => [column, sign])))
      .toEqual({ came_in: 1, used: -1, wasted: -1, count_diff: 1 });
  });
});

describe('queries (U-1, 3)', () => {
  it('a range of calendar days in order, at most 366; strict', () => {
    const ok = (query: Record<string, string>) => ingredientUsageQuerySchema.safeParse(query).success;
    expect(ok({ date_from: '2025-12-31', date_to: '2026-12-31', with_dishes: 'false', only_short: 'false' })).toBe(true);
    // Contract 6 fallback: dishes for at most 31 days (Master, speed).
    expect(ok({ date_from: '2026-12-01', date_to: '2026-12-31', with_dishes: 'true' })).toBe(true);
    expect(ok({ date_from: '2026-11-30', date_to: '2026-12-31', with_dishes: 'true' })).toBe(false);
    expect(ok({ date_from: '2026-09-30', date_to: '2026-12-31' })).toBe(true);
    expect(ok({ date_from: '2025-12-30', date_to: '2026-12-31' })).toBe(false);
    expect(ok({ date_from: '2026-12-02', date_to: '2026-12-01' })).toBe(false);
    expect(ok({ date_from: '2026-12-01' })).toBe(false);
    expect(ok({ date_from: '2026-12-01', date_to: '2026-12-01', with_dishes: 'yes' })).toBe(false);
    expect(ok({ date_from: '2026-12-01', date_to: '2026-12-01', location_id: 'x' })).toBe(false);
    expect(ok({ date_from: '2026-12-01', date_to: '2026-12-01', view: 'ITEM' })).toBe(false);
    const where = (query: Record<string, string>) => ingredientWhereUsedQuerySchema.safeParse(query).success;
    expect(where({ item_id: ITEM, date_from: '2026-12-01', date_to: '2026-12-20' })).toBe(true);
    expect(where({ date_from: '2026-12-01', date_to: '2026-12-20' })).toBe(false);
    expect(where({ item_id: ITEM, date_from: '2026-12-01', date_to: '2026-12-20', location_id: ITEM })).toBe(false);
  });

  it('the dish name of the screen and the CSV', () => {
    expect(dishName({ target_kind: 'SIZE', item_name: 'Pizza', size_name: 'Large' })).toBe('Pizza · Large');
    expect(dishName({ target_kind: 'ADDON', item_name: 'Toppings', size_name: 'Extra cheese' })).toBe('Toppings · Extra cheese');
    expect(dishName({ target_kind: 'PRODUCTION', item_name: null, size_name: null })).toBe('Batch banane mein');
  });
});

describe('permissions before anything is read (U-9)', () => {
  const usage = '/api/inventory/reports/ingredient-usage?date_from=2026-12-01&date_to=2026-12-01';
  const where = `/api/inventory/reports/ingredient-where-used?item_id=${ITEM}&date_from=2026-12-01&date_to=2026-12-01`;

  it('Ingredient usage needs stock.view and item.cost.view; Recipe mein kahan needs recipe.view', async () => {
    const cases: [string[], string, number][] = [
      [['stock.view'], usage, 403], [['item.cost.view'], usage, 403], [['recipe.view'], usage, 403],
      [['stock.view', 'item.cost.view'], where, 403], [['stock.view'], `${usage.replace('?', '/export.csv?')}`, 403],
      [['stock.view', 'item.cost.view'], where.replace('?', '/export.csv?'), 403],
    ];
    for (const [codes, url, status] of cases) {
      const response = await appFor(withCodes(codes)).inject({ method: 'GET', url });
      expect([codes, url, response.statusCode, response.json().error]).toEqual([codes, url, status, 'FORBIDDEN']);
    }
  });

  it('a bad query is 400 VALIDATION_ERROR, before the database', async () => {
    const owner = appFor(withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: 'branch-main' }) as AuthContext);
    for (const url of [`${usage}&x=1`, usage.replace('2026-12-01&date_to', '2026-12-02&date_to'), `${usage}&only_short=1`,
      '/api/inventory/reports/ingredient-where-used?date_from=2026-12-01&date_to=2026-12-01', `${where}&search=x`, `${usage.replace(/2026-12-01/g, '2999-01-01')}`]) {
      const response = await owner.inject({ method: 'GET', url });
      expect([url, response.statusCode, response.json().error]).toEqual([url, 400, 'VALIDATION_ERROR']);
    }
  });
});
