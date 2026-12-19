import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { MENU_EXPORT_COLUMNS, MENU_EXPORT_MAX_ROWS, menuExportCsv, menuExportQuerySchema, type MenuExportRows } from '../../src/pos/domain/menu-export.js';
import { readCsvTable } from '../../src/data-import/domain/csv.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 3.7 export without a database (docs/engineering/mahir-3.7-menu-export-import-contract.md E-1 –
 * E-8): the fixed columns, the file shape (BOM, CRLF, formula-safe text, Urdu kept, read back by the data-import
 * parser), the query, and the route through Fastify inject with a fake repository (menu.view first, the query before
 * the repository, the row limit, the download headers).
 */
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const ctx = (role: AuthContext['role'], permissions?: string[]): AuthContext => {
  const base = withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);
  return permissions ? { ...base, permissions: new Set(permissions) } : base;
};

const item = {
  code: 'P1', kind: 'ITEM' as const, name: 'Pizza, large', name_ur: 'پیزا', category: 'Pizza', department: 'Oven', item_active: true, available: false,
  size: 'Large', size_name_ur: 'بڑا', variant: null, price: '1600.00', size_sort_order: 1, size_active: true,
};

function setup(auth: AuthContext, rows: MenuExportRows['rows'] = [item]) {
  const calls: { method: string; args: unknown[] }[] = [];
  const repo = new Proxy({}, {
    get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
      calls.push({ method, args });
      if (method === 'menuVersion') return '7';
      if (method === 'menuExport') return { part: args[0], rows };
      throw new Error(`unexpected ${method}`);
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

describe('file shape (E-3, E-6)', () => {
  it('fixed columns per part', () => {
    expect(MENU_EXPORT_COLUMNS).toEqual({
      categories: ['name', 'name_ur', 'sort_order', 'color', 'active'],
      items: ['code', 'kind', 'name', 'name_ur', 'category', 'department', 'item_active', 'available', 'size', 'size_name_ur', 'variant', 'price',
        'size_sort_order', 'size_active'],
      addons: ['group', 'group_name_ur', 'min_select', 'max_select', 'group_active', 'addon', 'addon_name_ur', 'price', 'addon_active'],
      deals: ['deal_code', 'deal', 'part', 'part_name_ur', 'part_kind', 'quantity', 'part_active', 'option_item_code', 'option_item', 'option_size',
        'extra_price', 'option_active'],
    });
  });

  it('BOM, CRLF, quoted commas, Urdu kept, formula cells defused, empty cells for missing values', () => {
    const csv = menuExportCsv({ part: 'items', rows: [item, { ...item, code: null, name: '=HYPERLINK("x")', size: null, size_name_ur: null, price: null, size_sort_order: null, size_active: null }] });
    expect(csv.startsWith('\ufeffcode,kind,name,')).toBe(true);
    const lines = csv.split('\r\n');
    expect(lines[1]).toBe('P1,ITEM,"Pizza, large",پیزا,Pizza,Oven,true,false,Large,بڑا,,1600.00,1,true');
    expect(lines[2]).toBe(`,ITEM,"'=HYPERLINK(""x"")",پیزا,Pizza,Oven,true,false,,,,,,`);
    expect(lines[3]).toBe('');
  });

  it('every part reads back through the data-import parser with its own columns', () => {
    const parts: MenuExportRows[] = [
      { part: 'categories', rows: [{ name: 'Pizza', name_ur: 'پیزا', sort_order: 0, color: 'red', active: true }] },
      { part: 'items', rows: [item] },
      { part: 'addons', rows: [{ group: 'Toppings', group_name_ur: null, min_select: 0, max_select: null, group_active: true, addon: 'Cheese', addon_name_ur: 'پنیر', price: '150.00', addon_active: false }] },
      { part: 'deals', rows: [{ deal_code: 'D1', deal: 'Deal 1', part: 'Drink', part_name_ur: null, part_kind: 'CHOICE', quantity: 2, part_active: true,
        option_item_code: null, option_item: '7up', option_size: 'Regular', extra_price: '0.00', option_active: true }] },
    ];
    for (const data of parts) {
      const columns = MENU_EXPORT_COLUMNS[data.part];
      const table = readCsvTable(menuExportCsv(data), columns.map(name => ({ name, required: true })));
      expect(table.columns).toEqual(columns);
      expect(table.rows).toHaveLength(1);
    }
    const back = readCsvTable(menuExportCsv(parts[2]!), MENU_EXPORT_COLUMNS.addons.map(name => ({ name, required: false })));
    expect(back.rows[0]!.values).toMatchObject({ group: 'Toppings', addon_name_ur: 'پنیر', price: '150.00', max_select: '', addon_active: 'false' });
  });

  it('query: one known part, nothing else', () => {
    for (const part of ['categories', 'items', 'addons', 'deals']) expect(menuExportQuerySchema.parse({ part })).toEqual({ part });
    for (const bad of [{}, { part: 'prices' }, { part: 'items', extra: '1' }]) expect(menuExportQuerySchema.safeParse(bad).success).toBe(false);
  });
});

describe('GET /api/pos/menu/export.csv (E-1, E-4, E-8)', () => {
  it('menu.view: the file with download headers and the menu version; the repository gets the part, the limit + 1 and the caller', async () => {
    const { app, calls } = setup(ctx('CASHIER', ['menu.view']));
    const response = await app.inject({ method: 'GET', url: '/api/pos/menu/export.csv?part=items' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(response.headers['content-disposition']).toBe('attachment; filename="menu-items.csv"');
    expect(response.headers['x-menu-version']).toBe('7');
    expect(response.body).toContain('1600.00');
    const exported = calls.find(call => call.method === 'menuExport')!;
    expect(exported.args.slice(0, 2)).toEqual(['items', MENU_EXPORT_MAX_ROWS + 1]);
    expect((exported.args[2] as AuthContext).branchId).toBe('branch-1');
  });

  it('without menu.view: 403 before the query is read; nothing asked of the repository', async () => {
    const { app, calls } = setup(ctx('CASHIER', ['menu.price', 'menu.manage']));
    const response = await app.inject({ method: 'GET', url: '/api/pos/menu/export.csv?part=bad' });
    expect([response.statusCode, response.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(calls).toEqual([]);
  });

  it('a bad query: 400 before the repository', async () => {
    const { app, calls } = setup(ctx('MANAGER'));
    for (const url of ['/api/pos/menu/export.csv', '/api/pos/menu/export.csv?part=prices', '/api/pos/menu/export.csv?part=items&x=1']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it('more rows than the limit: 400 MENU_EXPORT_TOO_LARGE, no file', async () => {
    const { app } = setup(ctx('MANAGER'), Array.from({ length: MENU_EXPORT_MAX_ROWS + 1 }, () => item));
    const response = await app.inject({ method: 'GET', url: '/api/pos/menu/export.csv?part=items' });
    expect([response.statusCode, response.json().error, response.json().max_rows]).toEqual([400, 'MENU_EXPORT_TOO_LARGE', MENU_EXPORT_MAX_ROWS]);
  });
});
