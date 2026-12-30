import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { bulkGridQuerySchema, bulkSaveSchema, categoryPrefix, CODE_PREFIX_FALLBACK, fillCode, fillCodes, summarize, tidySpaces } from '../../src/pos/domain/bulk-edit.js';
import { AUDIT_TYPES_OF, bulkCells, describeAudit, overlappingBulk } from '../../src/pos/domain/menu-changes.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 3.6a without a database (docs/engineering/mahir-3.6a-bulk-edit-menu-check-contract.md B-1 – B-5,
 * C-1, 3): the grid query, the save body (fields, value rules of the edit routes, one cell per field, limits, strict),
 * the summary, tidySpaces, the BULK_EDIT row in the 3.5 list rules, and the three routes through Fastify inject with a
 * fake repository (menu.manage first, the body before the repository, menu.price for price cells).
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
      if (method === 'bulkGrid') return { rows: [], truncated: false };
      if (method === 'codeFillPreview') return { rows: [], total: 0, truncated: false };
      if (method === 'menuCheck') return { missing_code: [], missing_code_total: 0, missing_urdu: [], missing_urdu_total: 0, same_urdu_name: [], extra_spaces: [] };
      return { value: { menu_version: '8', changed: 1, summary: summarize([{ field: 'name' }]) }, menuVersion: '8' };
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

const cell = (extra: object = {}) => ({ target: 'ITEM', id: id(1), field: 'name', expected: 'Burger', value: 'Zinger', ...extra });
const priceCell = (extra: object = {}) => ({ target: 'SIZE', id: id(2), field: 'price', expected: '500', value: '550', ...extra });

describe('schemas (B-1, B-2)', () => {
  it('grid query: category, department, kind; strict', () => {
    expect(bulkGridQuerySchema.parse({})).toEqual({});
    expect(bulkGridQuerySchema.parse({ kind: 'DEAL', category_id: id(1).toUpperCase() })).toEqual({ kind: 'DEAL', category_id: id(1) });
    for (const bad of [{ kind: 'X' }, { department_id: 'x' }, { search: 'a' }]) expect(bulkGridQuerySchema.safeParse(bad).success).toBe(false);
  });

  it('a save: values pass the edit routes\' rules (name tidied, Urdu empty -> null, code format, price normalised); tool default GRID', () => {
    const parsed = bulkSaveSchema.parse({ cells: [cell({ value: '  Zinger   Burger ' }), cell({ field: 'name_ur', expected: null, value: '  ' }),
      cell({ field: 'code', expected: null, value: 'ZB-1' }), cell({ field: 'active', expected: true, value: false }),
      cell({ field: 'department_id', expected: id(5), value: id(6).toUpperCase() }), priceCell(), priceCell({ id: id(3), field: 'active', expected: true, value: false }),
      priceCell({ id: id(3), field: 'name', expected: 'Big  one', value: 'Big one' })] });
    expect(parsed.tool).toBe('GRID');
    expect(parsed.cells.map(c => c.value)).toEqual(['Zinger Burger', null, 'ZB-1', false, id(6), '550.00', false, 'Big one']);
    expect(bulkSaveSchema.parse({ tool: 'TIDY_SPACES', cells: [cell()] }).tool).toBe('TIDY_SPACES');
  });

  it('refused: unknown field / target, bad value, a cell twice, a price expected that is not a price, empty, too many, strict', () => {
    const bad = (body: object) => bulkSaveSchema.safeParse(body).success;
    for (const body of [
      { cells: [] }, { cells: [cell({ field: 'sort_order', value: 1 })] }, { cells: [priceCell({ field: 'variant_id', value: null })] },
      { cells: [cell({ target: 'ADDON' })] }, { cells: [cell({ value: '' })] }, { cells: [cell({ field: 'code', value: 'bad code' })] },
      { cells: [cell({ field: 'active', value: 'yes' })] }, { cells: [priceCell({ value: '-1' })] }, { cells: [priceCell({ value: '10000000' })] },
      { cells: [priceCell({ expected: null })] }, { cells: [priceCell({ expected: 'abc' })] }, { cells: [cell(), cell({ value: 'Other' })] },
      { cells: [cell({ extra: 1 })] }, { cells: [cell()], extra: 1 }, { tool: 'IMPORT', cells: [cell()] }, { cells: [cell({ id: 'x' })] },
      { cells: [cell({ expected: 'x'.repeat(401) })] },
      { cells: Array.from({ length: 1001 }, (_, n) => cell({ id: id(n + 10) })) },
      { cells: Array.from({ length: 501 }, (_, n) => priceCell({ id: id(n + 10) })) },
    ]) expect({ body: JSON.stringify(body).slice(0, 80), ok: bad(body) }).toEqual({ body: JSON.stringify(body).slice(0, 80), ok: false });
    expect(bad({ cells: Array.from({ length: 500 }, (_, n) => priceCell({ id: id(n + 10) })) })).toBe(true);
  });

  it('summary counts by kind; tidySpaces makes spaces plain, collapses runs and trims', () => {
    expect(summarize([{ field: 'price' }, { field: 'price' }, { field: 'name' }, { field: 'name_ur' }, { field: 'code' }, { field: 'category_id' },
      { field: 'department_id' }, { field: 'active' }])).toEqual({ prices: 2, names: 1, urdu_names: 1, codes: 1, categories: 1, departments: 1, on_off: 1, prep_times: 0 });
    expect(tidySpaces('  Chicken \u00a0 Tikka\u2003Pizza ')).toBe('Chicken Tikka Pizza');
    expect(tidySpaces('چکن  تکہ')).toBe('چکن تکہ');
    expect(tidySpaces('Plain')).toBe('Plain');
  });
});

describe('the BULK_EDIT row in the 3.5 rules (B-4)', () => {
  it('listed under BULK, one row with the count of cells, not undoable; a later bulk cell of the same record and field counts as changed since', () => {
    expect(AUDIT_TYPES_OF.BULK).toContain('BULK_EDIT');
    const after = { tool: 'GRID', summary: {}, cells: [{ target: 'ITEM', id: id(1), field: 'name', value: 'A' }, { target: 'SIZE', id: id(2), field: 'price', value: '1.00' }] };
    expect(describeAudit({ entity_type: 'BULK_EDIT', action: 'UPDATE', before: { cells: [] }, after })).toEqual({ changes: [], count: 2, group: null, reason: 'BULK' });
    expect(bulkCells({ cells: 'x' })).toEqual([]);
    expect(bulkCells(null)).toEqual([]);
    expect(overlappingBulk('ITEM', id(1), ['name', 'code'], [after])).toEqual(['name']);
    expect(overlappingBulk('SIZE', id(1), ['name'], [after])).toEqual([]);
    expect(overlappingBulk('ITEM', id(9), ['name'], [after])).toEqual([]);
  });
});

describe('routes (B-1, B-2, C-1)', () => {
  it('grid and check: menu.manage (403 before any read), X-Menu-Version, query checked before the repository', async () => {
    const cashier = setup(ctx('CASHIER'));
    expect((await cashier.app.inject({ method: 'GET', url: '/api/pos/menu/bulk' })).statusCode).toBe(403);
    expect((await cashier.app.inject({ method: 'GET', url: '/api/pos/menu/check' })).statusCode).toBe(403);
    expect(cashier.calls).toEqual([]);
    const manager = setup(ctx('MANAGER'));
    const grid = await manager.app.inject({ method: 'GET', url: `/api/pos/menu/bulk?kind=ITEM&department_id=${id(4)}` });
    expect([grid.statusCode, grid.headers['x-menu-version'], grid.json()]).toEqual([200, '7', { rows: [], truncated: false }]);
    expect(manager.calls.find(c => c.method === 'bulkGrid')!.args[0]).toEqual({ kind: 'ITEM', department_id: id(4) });
    expect((await manager.app.inject({ method: 'GET', url: '/api/pos/menu/bulk?x=1' })).statusCode).toBe(400);
    const check = await manager.app.inject({ method: 'GET', url: '/api/pos/menu/check' });
    expect([check.statusCode, check.headers['x-menu-version']]).toEqual([200, '7']);
  });

  it('save: menu.manage first, then menu.price for price cells, then the body (400); the parsed body reaches the repository', async () => {
    const cashier = setup(ctx('CASHIER'));
    expect((await cashier.app.inject({ method: 'POST', url: '/api/pos/menu/bulk', payload: { cells: 'x' } })).statusCode).toBe(403);
    const noPrice = setup(ctx('MANAGER', ['menu.view', 'menu.manage']));
    expect((await noPrice.app.inject({ method: 'POST', url: '/api/pos/menu/bulk', payload: { cells: [] } })).statusCode).toBe(400);
    const refused = await noPrice.app.inject({ method: 'POST', url: '/api/pos/menu/bulk', payload: { cells: [cell(), priceCell()] } });
    expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    // A malformed price cell without menu.price is still 403, not 400 (review MINOR).
    const malformed = await noPrice.app.inject({ method: 'POST', url: '/api/pos/menu/bulk', payload: { cells: [{ ...priceCell(), value: 'abc' }] } });
    expect([malformed.statusCode, malformed.json().error]).toEqual([403, 'FORBIDDEN']);
    expect(noPrice.calls.filter(c => c.method === 'bulkSave')).toEqual([]);
    const names = await noPrice.app.inject({ method: 'POST', url: '/api/pos/menu/bulk', payload: { cells: [cell()] } });
    expect([names.statusCode, names.headers['x-menu-version'], names.json().changed]).toEqual([200, '8', 1]);
    const priceOnly = setup(ctx('MANAGER', ['menu.view', 'menu.price']));
    expect((await priceOnly.app.inject({ method: 'POST', url: '/api/pos/menu/bulk', payload: { cells: [priceCell()] } })).statusCode).toBe(403);
    const owner = setup(ctx('OWNER'));
    await owner.app.inject({ method: 'POST', url: '/api/pos/menu/bulk', payload: { tool: 'PRICE_CHANGE', cells: [priceCell()] } });
    expect(owner.calls.find(c => c.method === 'bulkSave')!.args[0]).toEqual({ tool: 'PRICE_CHANGE',
      cells: [{ target: 'SIZE', id: id(2), field: 'price', expected: '500', value: '550.00' }] });
  });
});

describe('fill missing codes (C-4, PKQ-134 "Category + number")', () => {
  const source = (n: number, category: string, extra: object = {}) =>
    ({ id: id(n), kind: 'ITEM' as const, name: `Item ${n}`, category_id: id(100 + category.length), category_name: category, ...extra });

  it('prefix: first letter and the next consonant (owner examples Pizza = PZ, Drinks = DR), fallbacks', () => {
    expect(categoryPrefix('Pizza')).toBe('PZ');
    expect(categoryPrefix('Drinks')).toBe('DR');
    expect(categoryPrefix('Burgers')).toBe('BR');
    expect(categoryPrefix('Deals')).toBe('DL');
    expect(categoryPrefix('ice cream')).toBe('IC');
    expect(categoryPrefix('Soya')).toBe('SY');
    expect(categoryPrefix('  2 Pizzas ')).toBe('PZ');
    expect(categoryPrefix('Crêpes')).toBe('CR');
    expect(categoryPrefix('Éclairs')).toBe('EC');
    // No consonant after the first letter: the second letter; one letter: "X"; no Latin letter: the fallback.
    expect(categoryPrefix('Pie')).toBe('PI');
    expect(categoryPrefix('Aaa')).toBe('AA');
    expect(categoryPrefix('Q')).toBe('QX');
    expect(categoryPrefix('7 Q')).toBe('QX');
    expect(categoryPrefix('مشروبات')).toBe(CODE_PREFIX_FALLBACK);
    expect(categoryPrefix('123')).toBe('MN');
    expect(categoryPrefix('پیزا Pizza')).toBe('PZ');
  });

  it('numbers: from 01 in category order, 2 digits widening to 3; the code fits the menu code rule', () => {
    expect(fillCode('PZ', 1)).toBe('PZ-01');
    expect(fillCode('PZ', 99)).toBe('PZ-99');
    expect(fillCode('PZ', 100)).toBe('PZ-100');
    const filled = fillCodes([source(1, 'Pizza'), source(2, 'Drinks'), source(3, 'Pizza')], []);
    expect(filled.map(row => [row.id, row.code])).toEqual([[id(1), 'PZ-01'], [id(2), 'DR-01'], [id(3), 'PZ-02']]);
    expect(filled[0]).toEqual({ ...source(1, 'Pizza'), code: 'PZ-01' });
    expect(bulkSaveSchema.safeParse({ tool: 'FILL_CODES', cells: filled.map(row => ({ target: 'ITEM', id: row.id, field: 'code', expected: null, value: row.code })) }).success).toBe(true);
  });

  it('continues after the highest existing <prefix>-NN of the branch (any case, gaps kept), widening past 99; existing codes never given again', () => {
    const existing = ['PZ-07', 'pz-03', 'Dr-99', 'ZNG', 'PZ-X1', 'PZA-50', 'PZ-1234567', 'DL-100'];
    const filled = fillCodes([source(1, 'Pizza'), source(2, 'Drinks'), source(3, 'Drinks'), source(4, 'Deals')], existing);
    expect(filled.map(row => row.code)).toEqual(['PZ-08', 'DR-100', 'DR-101', 'DL-101']);
    // A number too long to continue (7 digits) is skipped, but the code itself is still never reused.
    expect(fillCodes([source(1, 'Pizza')], ['PZ-999999']).map(row => row.code)).toEqual(['PZ-1000000']);
    expect(fillCodes([source(1, 'Pizza')], ['PZ-999999', 'pz-1000000']).map(row => row.code)).toEqual(['PZ-1000001']);
    // Leading zeros count by value.
    expect(fillCodes([source(1, 'Pizza')], ['PZ-009']).map(row => row.code)).toEqual(['PZ-10']);
  });

  it('two categories with the same prefix share one series, so the numbers stay unique', () => {
    const filled = fillCodes([source(1, 'Pizza'), source(2, 'Pizzeria Specials'), source(3, 'Pizza')], ['PZ-02']);
    expect(filled.map(row => row.code)).toEqual(['PZ-03', 'PZ-04', 'PZ-05']);
    const codes = fillCodes([source(1, 'مشروبات'), source(2, 'Menu'), source(3, 'میٹھا')], []).map(row => row.code);
    expect(codes).toEqual(['MN-01', 'MN-02', 'MN-03']);
    expect(new Set(codes).size).toBe(3);
  });

  it('a FILL_CODES save carries only item codes that are empty now (expected null)', () => {
    const ok = { target: 'ITEM', id: id(1), field: 'code', expected: null, value: 'PZ-01' };
    expect(bulkSaveSchema.parse({ tool: 'FILL_CODES', cells: [ok] })).toEqual({ tool: 'FILL_CODES', cells: [ok] });
    for (const bad of [{ ...ok, expected: 'OLD' }, { ...ok, field: 'name', value: 'X' }, { ...ok, value: null }, { ...ok, target: 'SIZE', field: 'name', value: 'X' }]) {
      expect({ bad, ok: bulkSaveSchema.safeParse({ tool: 'FILL_CODES', cells: [bad] }).success }).toEqual({ bad, ok: false });
    }
    expect(bulkSaveSchema.safeParse({ tool: 'FILL_CODES', cells: [{ ...ok, value: 'PZ 01' }] }).success).toBe(false);
  });

  it('route GET /api/pos/menu/check/codes: menu.manage (403 before any read), X-Menu-Version', async () => {
    const cashier = setup(ctx('CASHIER'));
    expect((await cashier.app.inject({ method: 'GET', url: '/api/pos/menu/check/codes' })).statusCode).toBe(403);
    expect(cashier.calls).toEqual([]);
    const priceOnly = setup(ctx('MANAGER', ['menu.view', 'menu.price']));
    expect((await priceOnly.app.inject({ method: 'GET', url: '/api/pos/menu/check/codes' })).statusCode).toBe(403);
    const manager = setup(ctx('MANAGER'));
    const preview = await manager.app.inject({ method: 'GET', url: '/api/pos/menu/check/codes' });
    expect([preview.statusCode, preview.headers['x-menu-version'], preview.json()]).toEqual([200, '7', { rows: [], total: 0, truncated: false }]);
    expect(manager.calls.find(c => c.method === 'codeFillPreview')!.args[0]).toMatchObject({ branchId: 'branch-1' });
  });
});
