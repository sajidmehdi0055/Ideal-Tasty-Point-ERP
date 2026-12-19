import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import type { ImportBatch, ImportRepository, ImportTransaction } from '../../src/data-import/application/import-repository.js';
import { readCsvTable } from '../../src/data-import/domain/csv.js';
import { evaluateMenuRows } from '../../src/data-import/domain/evaluate-menu.js';
import { evaluateRows } from '../../src/data-import/domain/evaluate.js';
import { IMPORT_KINDS, KIND_COLUMNS, SNAPSHOT_PARTS, type ImportSnapshot } from '../../src/data-import/domain/kinds.js';
import { csvFile, csvTextValue, text } from '../../src/platform/text/csv.js';
import type { PosRepository } from '../../src/pos/application/pos-repository.js';
import { menuExportCsv } from '../../src/pos/domain/menu-export.js';
import { MenuImportRowFailure, type MenuImportApply, type MenuImportPriceChange, type MenuImportSize } from '../../src/pos/domain/menu-import.js';
import { refusedPriceRow } from '../../src/pos/persistence/menu-import-store.js';
import { validationError } from '../../src/pos/persistence/pos-errors.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 3.7 menu import without a database (docs/engineering/mahir-3.7-menu-export-import-contract.md I-1):
 * the kinds and columns, the row statuses (UPDATE / UNCHANGED / ERROR), read-only columns, permissions, an exported
 * file read back unchanged and then edited, and the preview / commit routes with fake repositories.
 */
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

const owner = withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: 'branch-a' } as AuthContext);
const limited = (permissions: string[]): AuthContext => ({ ...owner, role: 'MANAGER', permissions: new Set(permissions) });

const ITEM = '00000000-0000-4000-8000-000000000001';
const DEAL = '00000000-0000-4000-8000-000000000002';
const S_SMALL = '00000000-0000-4000-8000-000000000011';
const S_LARGE = '00000000-0000-4000-8000-000000000012';
const S_DEAL = '00000000-0000-4000-8000-000000000013';
const V_HALF = '00000000-0000-4000-8000-000000000021';
const V_OFF = '00000000-0000-4000-8000-000000000022';
const G_TOP = '00000000-0000-4000-8000-000000000031';
const A_CHEESE = '00000000-0000-4000-8000-000000000041';

const size = (over: Partial<MenuImportSize>): MenuImportSize => ({
  item_id: ITEM, size_id: S_SMALL, variant_id: null, code: 'P1', kind: 'ITEM', name: 'Pizza', name_ur: 'پیزا', category: 'Pizza',
  department: 'Oven', item_active: true, available: true, size: 'Small', size_name_ur: null, variant: null, price: '900.00', size_sort_order: 0,
  size_active: true, ...over,
});
const SNAPSHOT: ImportSnapshot = {
  menuSizes: [
    size({}),
    size({ size_id: S_LARGE, size: 'Large', size_name_ur: 'بڑا', price: '1600.00', size_sort_order: 1, variant_id: V_HALF, variant: 'Half' }),
    size({ item_id: DEAL, size_id: S_DEAL, code: 'D1', kind: 'DEAL', name: '=Family deal', name_ur: null, department: null, size: 'Regular', price: '2500.00' }),
  ],
  menuAddons: [{ group_id: G_TOP, addon_id: A_CHEESE, group: 'Toppings', group_name_ur: null, min_select: 0, max_select: 3, group_active: true,
    addon: 'Cheese', addon_name_ur: 'پنیر', price: '150.00', addon_active: true }],
  menuVariants: [{ id: V_HALF, name: 'Half', active: true }, { id: V_OFF, name: 'Old', active: false }],
};
const ALL = { price: true, manage: true };

/** The items part of the export for the snapshot, as the export writes it. */
const without = <T extends object>(row: T, keys: string[]) => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));
const exportedItems = (rows = SNAPSHOT.menuSizes!) =>
  menuExportCsv({ part: 'items', rows: rows.map(r => without(r, ['item_id', 'size_id', 'variant_id'])) as never });
const exportedAddons = () => menuExportCsv({ part: 'addons', rows: SNAPSHOT.menuAddons!.map(r => without(r, ['group_id', 'addon_id'])) as never });
const run = (kind: 'menu_sizes' | 'menu_prices', csv: string, rights = ALL, state = SNAPSHOT) =>
  evaluateMenuRows(kind, readCsvTable(csv, KIND_COLUMNS[kind]), state, rights);
const statuses = (result: ReturnType<typeof run>) => result.rows.map(r => r.status);

describe('kinds and columns', () => {
  it('menu_sizes and menu_prices are import kinds with the export\'s columns', () => {
    expect(IMPORT_KINDS.slice(-2)).toEqual(['menu_sizes', 'menu_prices']);
    expect(KIND_COLUMNS.menu_sizes.filter(c => c.required).map(c => c.name)).toEqual(['code', 'size']);
    expect(KIND_COLUMNS.menu_prices.filter(c => c.required).map(c => c.name)).toEqual(['price']);
    expect(KIND_COLUMNS.menu_prices.map(c => c.name)).toContain('addon');
    expect(SNAPSHOT_PARTS.menu_sizes).toEqual(['menuSizes', 'menuVariants']);
    expect(SNAPSHOT_PARTS.menu_prices).toEqual(['menuSizes', 'menuAddons']);
    expect(() => evaluateRows('menu_sizes', readCsvTable('code,size\nP1,Small\n', KIND_COLUMNS.menu_sizes), SNAPSHOT)).toThrow(/evaluateMenuRows/);
  });

  it('csvTextValue undoes the export\'s formula guard only', () => {
    expect(csvTextValue("'=Family deal")).toBe('=Family deal');
    expect(csvTextValue("'\u200e-x")).toBe('\u200e-x');
    expect(csvTextValue("'quoted")).toBe("'quoted");
    expect(csvTextValue('plain')).toBe('plain');
    // A value really stored with a leading ' before a trigger keeps it (3.7 review): the export adds one more '.
    expect(csvTextValue("''=x")).toBe("'=x");
  });

  it('every text cell the export writes reads back exactly, a leading \' included', () => {
    const values = ['=Family deal', "'=x", "''=x", "'\u200e-x", '\u200e\'@y', "'quoted", "'", "''", 'plain', 'a=b', '-', "'+1,2", 'say "hi"', 'پیزا'];
    const file = csvFile(['name'], values.map(value => [text(value)]));
    const read = readCsvTable(file, [{ name: 'name', required: true }]).rows.map(row => csvTextValue(row.values.name!));
    expect(read).toEqual(values);
  });
});

describe('round trip: export, edit, import (I-1)', () => {
  it('an exported items file reads back as menu_sizes and menu_prices with every row UNCHANGED', () => {
    const csv = exportedItems();
    expect(csv).toContain("'=Family deal");
    expect(statuses(run('menu_sizes', csv))).toEqual(['UNCHANGED', 'UNCHANGED', 'UNCHANGED']);
    expect(statuses(run('menu_prices', csv))).toEqual(['UNCHANGED', 'UNCHANGED', 'UNCHANGED']);
    expect(statuses(run('menu_prices', exportedAddons()))).toEqual(['UNCHANGED']);
  });

  it('edited cells become UPDATE rows with the size patch and the price change', () => {
    const edited = exportedItems([
      { ...SNAPSHOT.menuSizes![0]!, price: '950', size_name_ur: 'چھوٹا', size_active: false },
      { ...SNAPSHOT.menuSizes![1]!, variant: null },
      SNAPSHOT.menuSizes![2]!,
    ]);
    const result = run('menu_sizes', edited);
    expect(statuses(result)).toEqual(['UPDATE', 'UPDATE', 'UNCHANGED']);
    expect(result.rows[0]!.command).toEqual({ kind: 'menu_sizes', size: { item_id: ITEM, size_id: S_SMALL, patch: { name_ur: 'چھوٹا', active: false } },
      price: { target: 'SIZE', id: S_SMALL, price: '950.00', expected_price: '900.00' } });
    expect(result.rows[1]!.command).toEqual({ kind: 'menu_sizes', size: { item_id: ITEM, size_id: S_LARGE, patch: { variant_id: null } } });
    expect([...result.needs].sort()).toEqual(['menu.manage', 'menu.price']);
  });

  it('menu_prices changes prices only: a changed Urdu name there is an ERROR', () => {
    const edited = exportedItems([{ ...SNAPSHOT.menuSizes![0]!, price: '950', size_name_ur: 'چھوٹا' }]);
    const result = run('menu_prices', edited);
    expect(result.rows[0]!.status).toBe('ERROR');
    expect(result.rows[0]!.issues).toEqual([expect.objectContaining({ field: 'size_name_ur' })]);
    const price = run('menu_prices', 'code,size,price\np1, small ,950.5\n');
    expect(price.rows[0]!.command).toEqual({ kind: 'menu_prices', price: { target: 'SIZE', id: S_SMALL, price: '950.50', expected_price: '900.00' } });
    const addon = run('menu_prices', 'group,addon,price\ntoppings,CHEESE,175\n');
    expect(addon.rows[0]!.command).toEqual({ kind: 'menu_prices', price: { target: 'ADDON', id: A_CHEESE, price: '175.00', expected_price: '150.00' } });
  });
});

describe('row checks', () => {
  it('read-only columns may be empty or as exported (names by key, numbers and flags by value)', () => {
    const ok = run('menu_sizes', 'code,size,name,item_active,size_sort_order,category\nP1,Small,  PIZZA ,TRUE,0.0,\n');
    expect(statuses(ok)).toEqual(['UNCHANGED']);
    const changed = run('menu_sizes', 'code,size,name,item_active,size_sort_order\nP1,Small,Pasta,false,4\n');
    expect(changed.rows[0]!.issues.map(i => i.field)).toEqual(['name', 'item_active', 'size_sort_order']);
  });

  it('errors: missing code, unknown code / size / variant / group / add-on, repeats, bad values', () => {
    const csv = 'code,size,variant,size_active,price\n,Small,,,\nX9,Small,,,\nP1,Medium,,,\nP1,Small,Quarter,,\nP1,Large,,maybe,\nD1,Regular,,,12.345\nP1,Small,,,\n';
    const result = run('menu_sizes', csv);
    expect(result.rows.map(r => [r.status, r.issues[0]?.field])).toEqual([
      ['ERROR', 'code'], ['ERROR', 'code'], ['ERROR', 'size'], ['ERROR', 'variant'], ['ERROR', 'size_active'], ['ERROR', 'price'],
      ['ERROR', 'size'],
    ]);
    expect(result.rows[0]!.issues[0]!.message).toMatch(/give the item a code/);
    expect(result.rows[6]!.issues[0]!.message).toMatch(/Same size as row 5/);
    const addons = run('menu_prices', 'code,size,group,addon,price\n,,Sauces,Cheese,1\n,,Toppings,Olive,1\nP1,Small,Toppings,Cheese,1\n');
    expect(addons.rows.map(r => r.issues[0]?.field ?? null)).toEqual(['group', 'addon', null]);
  });

  it('rows of an item without sizes / a group without add-ons are UNCHANGED; columns of the other form are refused', () => {
    expect(statuses(run('menu_sizes', 'code,size,price\nP9,,\n'))).toEqual(['UNCHANGED']);
    expect(statuses(run('menu_prices', 'group,addon,price\nToppings,,\n'))).toEqual(['UNCHANGED']);
    const foreign = run('menu_prices', 'code,size,addon_active,price\nP1,Small,true,950\n');
    expect(foreign.rows[0]!.issues).toEqual([expect.objectContaining({ field: 'addon_active' })]);
  });

  it('deal rules, inactive variant, and the last active size of an active item', () => {
    const deal = run('menu_sizes', 'code,size,variant,size_active\nD1,Regular,Half,false\nP1,Small,Old,\n');
    expect(deal.rows[0]!.issues.map(i => i.field)).toEqual(['variant', 'size_active']);
    expect(deal.rows[1]!.issues[0]!.message).toMatch(/switched off/);
    const lastOff = run('menu_sizes', 'code,size,size_active\nP1,Small,false\nP1,Large,false\n');
    expect(lastOff.rows.map(r => r.issues[0]?.message)).toEqual(['An active item needs at least one active size', 'An active item needs at least one active size']);
    const moved = { ...SNAPSHOT, menuSizes: [SNAPSHOT.menuSizes![0]!, { ...SNAPSHOT.menuSizes![1]!, size_active: false }] };
    expect(statuses(run('menu_sizes', 'code,size,size_active\nP1,Small,false\nP1,Large,true\n', ALL, moved))).toEqual(['UPDATE', 'UPDATE']);
  });

  it('without menu.price a price change is an ERROR; without menu.manage a size change is', () => {
    const result = run('menu_sizes', 'code,size,size_name_ur,price\nP1,Small,,950\nP1,Large,نیا,\n', { price: false, manage: false });
    expect(result.rows.map(r => r.issues[0]?.message)).toEqual(['Changing a price needs the permission "menu.price"',
      'Changing a size needs the permission "menu.manage"']);
    expect([...result.needs].sort()).toEqual(['menu.manage', 'menu.price']);
  });
});

describe('preview / commit routes', () => {
  function setup(auth: AuthContext, state: ImportSnapshot = SNAPSHOT, applyError?: unknown) {
    const batches: { batch: unknown; id: string | undefined }[] = [];
    const importRepository = {
      loadSnapshot: vi.fn<ImportRepository['loadSnapshot']>().mockResolvedValue(state),
      inImportTransaction: vi.fn(<T>(work: (tx: ImportTransaction) => Promise<T>) => work({
        loadSnapshot: async () => state,
        insertBatch: async (batch, ctx, id) => {
          batches.push({ batch, id });
          return { ...batch, id: id ?? 'x', branch_id: ctx.branchId, actor_user_id: ctx.userId, created_at: '2026-12-19T10:00:00.000Z' } as ImportBatch;
        },
      })) as ImportRepository['inImportTransaction'],
    } satisfies ImportRepository;
    const applied: MenuImportApply[] = [];
    const posRepository = new Proxy({}, {
      get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
        if (method !== 'applyMenuImport') throw new Error(`unexpected ${method}`);
        if (applyError) throw applyError;
        applied.push(args[0] as MenuImportApply);
      }),
    }) as PosRepository;
    const unused = new Proxy({}, { get: () => vi.fn() });
    const app = buildApp({
      repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockTransferRepository: unused as never, stockRepository: unused as never, goodsReceiptRepository: unused as never,
      purchaseOrderRepository: unused as never, importRepository, posRepository, authProvider: async () => auth,
    });
    apps.push(app);
    return { app, applied, batches };
  }
  const post = (app: FastifyInstance, path: string, payload: object) => app.inject({ method: 'POST', url: `/api/admin/imports/${path}`, payload });
  const CSV = 'code,size,size_active,price\nP1,Small,,950\nP1,Large,false,\nD1,Regular,,\n';

  it('preview shows UPDATE / UNCHANGED counts; commit writes one menu import and the batch with the same id', async () => {
    const { app, applied, batches } = setup(owner);
    const preview = await post(app, 'preview', { kind: 'menu_sizes', file_name: 'menu-items.csv', csv: CSV });
    expect(preview.statusCode).toBe(200);
    expect(preview.json().summary).toEqual({ total: 3, new: 0, already_exists: 0, duplicate_in_file: 0, possible_duplicate: 0, error: 0, update: 2, unchanged: 1 });
    expect(preview.json().rows[0]).not.toHaveProperty('command');
    const commit = await post(app, 'commit', { kind: 'menu_sizes', file_name: 'menu-items.csv', csv: CSV, checksum: preview.json().checksum });
    expect(commit.statusCode).toBe(201);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toEqual({
      batch_id: batches[0]!.id, kind: 'menu_sizes', file_name: 'menu-items.csv',
      sizes: [{ row: 3, item_id: ITEM, size_id: S_LARGE, patch: { active: false } }],
      prices: [{ row: 2, target: 'SIZE', id: S_SMALL, price: '950.00', expected_price: '900.00' }],
    });
    expect(commit.json()).toMatchObject({ id: batches[0]!.id, rows_total: 3, rows_new: 2, rows_skipped: 1 });
  });

  it('a file with nothing to change records the batch and writes no menu change', async () => {
    const { app, applied, batches } = setup(owner);
    const csv = exportedItems();
    const checksum = (await post(app, 'preview', { kind: 'menu_prices', file_name: 'm.csv', csv })).json().checksum;
    const commit = await post(app, 'commit', { kind: 'menu_prices', file_name: 'm.csv', csv, checksum });
    expect(commit.statusCode).toBe(201);
    expect(applied).toEqual([]);
    expect(batches[0]!.batch).toMatchObject({ rows_new: 0, rows_skipped: 3 });
  });

  it('commit without menu.price is 403 FORBIDDEN before anything is written; preview marks the row', async () => {
    const { app, applied } = setup(limited(['data.import', 'menu.view', 'menu.manage']));
    const preview = await post(app, 'preview', { kind: 'menu_sizes', file_name: 'm.csv', csv: CSV });
    expect(preview.json().rows[0].status).toBe('ERROR');
    const commit = await post(app, 'commit', { kind: 'menu_sizes', file_name: 'm.csv', csv: CSV, checksum: preview.json().checksum });
    expect(commit.statusCode).toBe(403);
    expect(commit.json()).toMatchObject({ error: 'FORBIDDEN', message: 'This import needs the permission "menu.price"' });
    expect(applied).toEqual([]);
    expect((await post(setup(limited(['menu.price', 'menu.manage'])).app, 'preview', { kind: 'menu_sizes', file_name: 'm.csv', csv: CSV })).statusCode).toBe(403);
  });

  it('commit is 403 before anything is written: price rows without menu.price, size rows without menu.manage', async () => {
    const prices = 'code,size,price\nP1,Small,950\n';
    const noPrice = setup(limited(['data.import', 'menu.view', 'menu.manage']));
    const checksum = (await post(noPrice.app, 'preview', { kind: 'menu_prices', file_name: 'p.csv', csv: prices })).json().checksum;
    const commit = await post(noPrice.app, 'commit', { kind: 'menu_prices', file_name: 'p.csv', csv: prices, checksum });
    expect([commit.statusCode, commit.json().message]).toEqual([403, 'This import needs the permission "menu.price"']);
    const sizes = 'code,size,size_active\nP1,Large,false\n';
    const noManage = setup(limited(['data.import', 'menu.view', 'menu.price']));
    const again = (await post(noManage.app, 'preview', { kind: 'menu_sizes', file_name: 's.csv', csv: sizes })).json().checksum;
    const refused = await post(noManage.app, 'commit', { kind: 'menu_sizes', file_name: 's.csv', csv: sizes, checksum: again });
    expect([refused.statusCode, refused.json().message]).toEqual([403, 'This import needs the permission "menu.manage"']);
    expect([noPrice.applied, noPrice.batches, noManage.applied, noManage.batches]).toEqual([[], [], [], []]);
  });

  it('a writer refusal is IMPORT_ROW_FAILED with the row; other errors stay visible', async () => {
    const refused = setup(owner, SNAPSHOT, new MenuImportRowFailure(3, new AppError(409, 'MENU_LAST_ACTIVE_SIZE', 'Keep one size on')));
    const checksum = (await post(refused.app, 'preview', { kind: 'menu_sizes', file_name: 'm.csv', csv: CSV })).json().checksum;
    const commit = await post(refused.app, 'commit', { kind: 'menu_sizes', file_name: 'm.csv', csv: CSV, checksum });
    expect(commit.statusCode).toBe(422);
    expect(commit.json()).toMatchObject({ error: 'IMPORT_ROW_FAILED', row: 3, reason: 'MENU_LAST_ACTIVE_SIZE' });
    const broken = setup(owner, SNAPSHOT, new Error('database down'));
    const again = (await post(broken.app, 'preview', { kind: 'menu_sizes', file_name: 'm.csv', csv: CSV })).json().checksum;
    expect((await post(broken.app, 'commit', { kind: 'menu_sizes', file_name: 'm.csv', csv: CSV, checksum: again })).statusCode).toBe(500);
  });

  it('a file with errors is 422 IMPORT_HAS_ERRORS; a confirmed row is refused (no possible duplicates in menu files)', async () => {
    const { app, applied } = setup(owner);
    const bad = 'code,size,price\nP1,Small,abc\n';
    const checksum = (await post(app, 'preview', { kind: 'menu_sizes', file_name: 'm.csv', csv: bad })).json().checksum;
    expect((await post(app, 'commit', { kind: 'menu_sizes', file_name: 'm.csv', csv: bad, checksum })).json().error).toBe('IMPORT_HAS_ERRORS');
    const ok = (await post(app, 'preview', { kind: 'menu_sizes', file_name: 'm.csv', csv: CSV })).json().checksum;
    const confirmed = await post(app, 'commit', { kind: 'menu_sizes', file_name: 'm.csv', csv: CSV, checksum: ok, confirmed_rows: [2] });
    expect(confirmed.json().error).toBe('IMPORT_CONFIRMATION_INVALID');
    expect(applied).toEqual([]);
  });
});

describe('the refused price row (3.7 review)', () => {
  const change = (row: number, target: 'SIZE' | 'ADDON', id: string): MenuImportPriceChange => ({ row, target, id, price: '1.00', expected_price: '2.00' });
  const prices = [change(2, 'SIZE', S_SMALL), change(5, 'SIZE', S_LARGE), change(9, 'ADDON', A_CHEESE)];

  it('is the row of the target the writer named (409 PRICE_CHANGED, 404) or of the change index it named (400)', () => {
    const stale = new AppError(409, 'PRICE_CHANGED', 'changed', { targets: [{ target: 'ADDON', id: A_CHEESE, current_price: '160.00' }] });
    expect(refusedPriceRow(prices, stale)).toBe(9);
    expect(refusedPriceRow(prices, new AppError(404, 'PRICE_TARGET_NOT_FOUND', 'gone', { targets: [{ target: 'SIZE', id: S_LARGE }] }))).toBe(5);
    // The same id under another target is not the refused row.
    expect(refusedPriceRow(prices, new AppError(404, 'PRICE_TARGET_NOT_FOUND', 'gone', { targets: [{ target: 'ADDON', id: S_LARGE }] }))).toBe(2);
    expect(refusedPriceRow(prices, validationError(['changes', 1, 'id'], 'no'))).toBe(5);
  });

  it('falls back to the first price row when the error names no change', () => {
    expect(refusedPriceRow(prices, new Error('database down'))).toBe(2);
    expect(refusedPriceRow(prices, validationError(['changes', 7, 'id'], 'no'))).toBe(2);
    expect(refusedPriceRow(prices, new AppError(409, 'X', 'x'))).toBe(2);
  });
});
