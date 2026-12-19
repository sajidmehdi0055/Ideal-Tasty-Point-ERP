import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { importChecksum, ImportService, type ImportTargets } from '../../src/data-import/application/import-service.js';
import type { ImportRepository } from '../../src/data-import/application/import-repository.js';
import { readCsvTable } from '../../src/data-import/domain/csv.js';
import { evaluateRows, summarise } from '../../src/data-import/domain/evaluate.js';
import { IMPORT_KINDS, KIND_COLUMNS, SNAPSHOT_PARTS, type ImportSnapshot } from '../../src/data-import/domain/kinds.js';
import { BranchNamedListService, type BranchNamedListRepository } from '../../src/inventory/application/branch-named-list-service.js';
import type { RecipeRepository } from '../../src/inventory/application/recipe-repository.js';
import { namedListInputSchema, namedListPatchSchema } from '../../src/inventory/domain/branch-named-list.js';
import { ITEM_CATEGORY_ERRORS, itemCategoryInputSchema } from '../../src/inventory/domain/item-category.js';
import { recipeListQuerySchema } from '../../src/inventory/domain/recipe.js';
import { RECIPE_GROUP_ERRORS, recipeGroupSetSchema, type RecipeGroup } from '../../src/inventory/domain/recipe-group.js';
import type { ItemCategory } from '../../src/inventory/domain/item-category.js';

/**
 * Mahir parity slice 5.2 recipe tools without a database (docs/engineering/mahir-5.2-recipe-tools-contract.md 6):
 * the generic branch named list in both configurations (item categories, recipe groups), the group body and list
 * filter, the group routes through Fastify inject, and the recipe import evaluation per column rule with its checksum.
 */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const ctx = (permissions: string[], role = 'MANAGER'): AuthContext => ({ userId: 'u-1', role, branchId: 'branch-1', permissions: new Set(permissions) });

describe('branch named list (contract 3.1)', () => {
  it('one schema: name 1 … 60 trimmed, no control characters; patch needs a field (item categories and recipe groups alike)', () => {
    expect(itemCategoryInputSchema).toBe(namedListInputSchema);
    expect(namedListInputSchema.parse({ name: '  Biryani ' })).toEqual({ name: 'Biryani' });
    for (const name of ['', '  ', 'x'.repeat(61), 'Bir\u0007yani']) expect(namedListInputSchema.safeParse({ name }).success).toBe(false);
    expect(namedListPatchSchema.safeParse({}).success).toBe(false);
    expect(namedListPatchSchema.safeParse({ active: false }).success).toBe(true);
  });

  it('each configuration has its own permissions and error codes', async () => {
    expect(ITEM_CATEGORY_ERRORS.duplicate(id(3))).toMatchObject({ status: 409, code: 'DUPLICATE_ITEM_CATEGORY_NAME', details: { existing_id: id(3) } });
    expect(RECIPE_GROUP_ERRORS.duplicate(undefined)).toMatchObject({ status: 409, code: 'DUPLICATE_RECIPE_GROUP_NAME', details: {} });
    const repository = <E>(): BranchNamedListRepository<E> => ({ create: vi.fn(), update: vi.fn(async () => null), list: vi.fn(async () => []) });
    const categories = new BranchNamedListService<ItemCategory>(repository(), { label: 'Item categories', view: 'item.view', manage: 'item.edit',
      errors: ITEM_CATEGORY_ERRORS });
    const groups = new BranchNamedListService<RecipeGroup>(repository(), { label: 'Recipe groups', view: 'recipe.view', manage: 'recipe.manage',
      errors: RECIPE_GROUP_ERRORS });
    await expect(categories.list({}, ctx(['recipe.view']))).rejects.toMatchObject({ status: 403 });
    await expect(groups.list({}, ctx(['recipe.view']))).resolves.toEqual([]);
    await expect(groups.create({ name: 'Pizza' }, ctx(['recipe.view']))).rejects.toMatchObject({ status: 403 });
    await expect(groups.update(id(1), { active: false }, ctx(['recipe.manage']))).rejects.toMatchObject({ status: 404, code: 'RECIPE_GROUP_NOT_FOUND' });
    await expect(categories.update(id(1), { active: false }, ctx(['item.edit']))).rejects.toMatchObject({ code: 'ITEM_CATEGORY_NOT_FOUND' });
    await expect(new BranchNamedListService<RecipeGroup>(null, { label: 'Recipe groups', view: 'recipe.view', manage: 'recipe.manage',
      errors: RECIPE_GROUP_ERRORS }).list({}, ctx(['recipe.view'])))
      .rejects.toThrow(/Recipe groups are not available/);
  });
});

describe('group body and list filter (contract 3.1, 3.2)', () => {
  it('group_id is a uuid or null, nothing else; the list filter takes a group or "none"', () => {
    expect(recipeGroupSetSchema.parse({ group_id: null })).toEqual({ group_id: null });
    expect(recipeGroupSetSchema.parse({ group_id: id(1).toUpperCase() })).toEqual({ group_id: id(1) });
    for (const bad of [{}, { group_id: 'x' }, { group_id: id(1), name: 'x' }]) expect(recipeGroupSetSchema.safeParse(bad).success).toBe(false);
    expect(recipeListQuerySchema.parse({ group_id: 'none' }).group_id).toBe('none');
    expect(recipeListQuerySchema.parse({ kind: 'BATCH', group_id: id(2) }).group_id).toBe(id(2));
    expect(recipeListQuerySchema.safeParse({ group_id: 'all' }).success).toBe(false);
  });
});

describe('group routes (contract 3.1)', () => {
  const GROUP: RecipeGroup = { id: id(9), name: 'Biryani', active: true, recipe_count: 0, created_at: 'x', updated_at: 'x' };
  function setup(auth: AuthContext) {
    const recipeRepository = {
      ...Object.fromEntries(['list', 'summary', 'detail', 'save', 'versions', 'review', 'changes', 'decide', 'withdraw', 'rates'].map(k => [k, vi.fn()])),
      setGroup: vi.fn(async () => ({ group: { id: GROUP.id, name: GROUP.name, active: true } })),
      groups: { create: vi.fn(async () => GROUP), update: vi.fn(async () => null), list: vi.fn(async () => [GROUP]) },
    } as unknown as RecipeRepository & { setGroup: ReturnType<typeof vi.fn>; groups: Record<string, ReturnType<typeof vi.fn>> };
    const unused = new Proxy({}, { get: () => vi.fn() });
    const app = buildApp({
      repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
      stockTransferRepository: unused as never, recipeRepository, authProvider: async () => auth,
    });
    apps.push(app);
    return { app, repo: recipeRepository };
  }

  it('groups: list recipe.view, create / edit recipe.manage; 404 RECIPE_GROUP_NOT_FOUND', async () => {
    const viewer = setup(ctx(['recipe.view']));
    expect((await viewer.app.inject({ method: 'GET', url: '/api/inventory/recipe-groups?active=true&search=bi' })).json()).toEqual([GROUP]);
    expect(viewer.repo.groups.list).toHaveBeenCalledWith({ active: true, search: 'bi' }, expect.anything());
    expect((await viewer.app.inject({ method: 'POST', url: '/api/inventory/recipe-groups', payload: { name: 'Pizza' } })).statusCode).toBe(403);
    const { app } = setup(ctx(['recipe.view', 'recipe.manage']));
    expect((await app.inject({ method: 'POST', url: '/api/inventory/recipe-groups', payload: { name: 'Pizza' } })).statusCode).toBe(201);
    const missing = await app.inject({ method: 'PATCH', url: `/api/inventory/recipe-groups/${id(9)}`, payload: { name: 'BBQ' } });
    expect([missing.statusCode, missing.json().error]).toEqual([404, 'RECIPE_GROUP_NOT_FOUND']);
  });

  it('set group: recipe.manage; body 400 before the target; a bad path id is 404; MENU and BATCH kinds', async () => {
    expect((await setup(ctx(['recipe.view'])).app.inject({ method: 'PUT', url: `/api/inventory/recipes/${id(1)}/group`, payload: { group_id: null } })).statusCode).toBe(403);
    const { app, repo } = setup(ctx(['recipe.view', 'recipe.manage']));
    expect((await app.inject({ method: 'PUT', url: `/api/inventory/recipes/${id(1)}/group`, payload: { group_id: 'x' } })).statusCode).toBe(400);
    const bad = await app.inject({ method: 'PUT', url: '/api/inventory/recipes/nope/group', payload: { group_id: null } });
    expect([bad.statusCode, bad.json().error]).toEqual([404, 'RECIPE_TARGET_NOT_FOUND']);
    const menu = await app.inject({ method: 'PUT', url: `/api/inventory/recipes/${id(1)}/group`, payload: { group_id: id(9) } });
    expect(menu.json()).toEqual({ group: { id: id(9), name: 'Biryani', active: true } });
    expect(repo.setGroup).toHaveBeenLastCalledWith({ kind: 'MENU', id: id(1) }, id(9), expect.anything());
    await app.inject({ method: 'PUT', url: `/api/inventory/batch-recipes/${id(2)}/group`, payload: { group_id: null } });
    expect(repo.setGroup).toHaveBeenLastCalledWith({ kind: 'BATCH', id: id(2) }, null, expect.anything());
  });
});

/* ---------- recipe import (contract 3.3) ---------- */

const ITEMS = {
  cheese: { id: id(40), item_code: 'ITM-000001', item_name: 'Cheese', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', active: true },
  box: { id: id(41), item_code: 'ITM-000002', item_name: 'Box', primary_item_type: 'RAW_MATERIAL', base_uom: 'PCS', active: true },
  sauce: { id: id(42), item_code: 'ITM-000003', item_name: 'Sauce', primary_item_type: 'WIP_SEMI_FINISHED', base_uom: 'KG', active: true },
  old: { id: id(43), item_code: 'ITM-000004', item_name: 'Old', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', active: false },
  dough: { id: id(44), item_code: 'ITM-000005', item_name: 'Dough', primary_item_type: 'WIP_SEMI_FINISHED', base_uom: 'KG', active: true },
  oil: { id: id(45), item_code: 'ITM-000006', item_name: 'Oil', primary_item_type: 'RAW_MATERIAL', base_uom: 'LITER', active: true },
};
const SNAPSHOT: ImportSnapshot = {
  recipeTargets: [
    { target_kind: 'SIZE', target_id: id(1), menu_item_id: id(100), item_code: 'PZ1', item_name: 'Pizza', size_name: 'Large', active: true },
    { target_kind: 'SIZE', target_id: id(2), menu_item_id: id(100), item_code: 'PZ1', item_name: 'Pizza', size_name: 'Small', active: true },
    { target_kind: 'SIZE', target_id: id(3), menu_item_id: id(101), item_code: null, item_name: 'Burger', size_name: 'Regular', active: true },
    { target_kind: 'SIZE', target_id: id(4), menu_item_id: id(102), item_code: null, item_name: 'Burger', size_name: 'Regular', active: true },
    { target_kind: 'SIZE', target_id: id(5), menu_item_id: id(103), item_code: 'TEA', item_name: 'Tea', size_name: 'Cup', active: true },
    { target_kind: 'ADDON', target_id: id(6), menu_item_id: null, item_code: null, item_name: 'Toppings', size_name: 'Extra cheese', active: true },
  ],
  recipeItems: Object.values(ITEMS),
  recipePacks: [
    { id: id(60), item_id: id(41), pack_unit: 'CARTON', conversion_factor: '100', active: true },
    { id: id(61), item_id: id(45), pack_unit: 'TIN', conversion_factor: '16', active: true },
    { id: id(62), item_id: id(45), pack_unit: 'TIN', conversion_factor: '5', active: true },
    { id: id(63), item_id: id(40), pack_unit: 'BAG', conversion_factor: '2', active: false },
  ],
  recipeHeads: [{ target_id: id(5), active_no: 3, pending_no: null }, { target_id: id(2), active_no: null, pending_no: 1 }],
  recipeGroups: [{ id: id(80), name: 'Pizza', active: true }, { id: id(81), name: 'Old group', active: false }],
};
const MENU_HEADER = 'menu_item,size,addon_group,addon,group,stock_item,quantity,unit,order_types\n';
const BATCH_HEADER = 'wip_item,output_quantity,extra_cost,instructions,group,stock_item,quantity,unit,waste_pct\n';
const menu = (body: string, state = SNAPSHOT) => evaluateRows('menu_recipes', readCsvTable(MENU_HEADER + body, KIND_COLUMNS.menu_recipes), state);
const batch = (body: string, state = SNAPSHOT) => evaluateRows('batch_recipes', readCsvTable(BATCH_HEADER + body, KIND_COLUMNS.batch_recipes), state);
const messages = (rows: ReturnType<typeof menu>) => rows.map(r => r.issues.map(i => `${i.field}: ${i.message}`).join(' | '));

describe('recipe import evaluation (contract 3.3)', () => {
  it('a NEW menu recipe: rows grouped by target (not adjacent), command on the first row, pack and order types, group', () => {
    const rows = menu([
      'PZ1,Large,,,pizza,Cheese,0.18,,',
      'Tea,Cup,,,,ITM-000001,1,,', // ALREADY_EXISTS (v3)
      'pizza,large,,,,Box,1,carton,dine_in;takeaway',
      ',,Toppings,Extra Cheese,,cheese,0.05,kg,',
    ].join('\n'));
    expect(rows.map(r => r.status)).toEqual(['NEW', 'ALREADY_EXISTS', 'NEW', 'NEW']);
    expect(rows[0]!.command).toEqual({
      kind: 'menu_recipes', target_id: id(1), group_id: id(80), body: {
        base_version_id: null,
        lines: [{ item_id: id(40), pack_variant_id: null, quantity: '0.18' },
          { item_id: id(41), pack_variant_id: id(60), quantity: '1', order_types: ['DINE_IN', 'TAKEAWAY'] }],
      },
    });
    expect(rows[2]!.command).toBeUndefined();
    expect(rows[3]!.command).toMatchObject({ target_id: id(6), group_id: null });
    expect(messages(rows)[1]).toBe('size: Recipe already exists (v3); change it on the recipe screen');
    expect(summarise(rows)).toMatchObject({ total: 4, new: 3, already_exists: 1, error: 0, duplicate_in_file: 0, possible_duplicate: 0 });
  });

  it('target errors stay on their row: unknown / ambiguous menu item, size of another item, both forms, add-on group mismatch', () => {
    const rows = menu([
      'Pasta,Large,,,,Cheese,1,,',
      'Burger,Regular,,,,Cheese,1,,',
      'Pizza,Regular,,,,Cheese,1,,',
      'Pizza,Large,Toppings,Extra cheese,,Cheese,1,,',
      ',,Toppings,Olives,,Cheese,1,,',
      ',,Sauces,Extra cheese,,Cheese,1,,',
      'Pizza,,,,,Cheese,1,,',
      ',,,,,Cheese,1,,',
      'Deal 1,Family,,,,Cheese,1,,',
    ].join('\n'));
    expect(rows.every(r => r.status === 'ERROR')).toBe(true);
    expect(messages(rows)).toEqual([
      'menu_item: Unknown menu item "Pasta"',
      'menu_item: Several menu items are named "Burger" (no code, no code); use the code',
      'size: Unknown size "Regular" of "Pizza"',
      'null: Give either menu_item + size or addon_group + addon on a row, not both',
      'addon: Unknown add-on "Olives" in group "Toppings"',
      'addon_group: Unknown add-on group "Sauces"',
      'size: A value is required',
      'menu_item: A value is required: menu_item + size, or addon_group + addon',
      'menu_item: Unknown menu item "Deal 1"',
    ]);
  });

  it('line rules: base vs pack unit (ambiguous, inactive pack), order types, quantity, inactive item; errors spread to the whole recipe', () => {
    const rows = menu([
      'Pizza,Large,,,,Cheese,0.1,bag,',
      'Pizza,Large,,,,Oil,1,tin,',
      'Pizza,Large,,,,Box,1,,DINE_IN;;TAKEAWAY',
      'Pizza,Large,,,,Box,0,,',
      'Pizza,Large,,,,Old,1,,',
      'Pizza,Large,,,,Cheese,1,,',
      'Pizza,Large,,,,ITM-000006,1,,PICNIC',
      ',,Toppings,Extra cheese,,Cheese,1,,dine_in;dine_in',
    ].join('\n'));
    expect(rows.map(r => r.status)).toEqual(Array(8).fill('ERROR'));
    const text = messages(rows);
    expect(text[0]).toBe('unit: "bag" is not the base unit "KG" or an active pack unit of ITM-000001 "Cheese"');
    expect(text[1]).toBe('unit: Several active packs of ITM-000006 use "tin"; use the base unit "LITER"');
    expect(text[2]).toMatch(/^order_types: Separate order types with ";"/);
    expect(text[3]).toMatch(/^quantity: quantity must be greater than 0/);
    expect(text[4]).toBe('stock_item: Item ITM-000004 "Old" is inactive');
    expect(text[5]).toBe('stock_item: Same stock item as row 2');
    expect(text[6]).toMatch(/^stock_item: Same stock item as row 3 \| order_types: Invalid option/);
    expect(text[7]).toMatch(/^order_types: order_types names an order type once/);
  });

  it('a recipe-level error marks its clean rows "Recipe has errors in row N"; header values must be empty or equal; > 40 lines', () => {
    const rows = menu(['Pizza,Large,,,Pizza,Cheese,1,,', 'Pizza,Large,,,Old group,Box,1,,', 'Pizza,Large,,,,Oil,1,,'].join('\n'));
    expect(messages(rows)).toEqual(['null: Recipe has errors in row 3',
      'group: Differs from the recipe\'s first row (row 2); leave it empty or write the same value', 'null: Recipe has errors in row 3']);
    expect(messages(menu('Pizza,Large,,,Old group,Cheese,1,,'))).toEqual(['group: Recipe group "Old group" is switched off']);
    expect(messages(menu('Pizza,Large,,,Nope,Cheese,1,,'))).toEqual(['group: Unknown recipe group "Nope"']);
    const many = Array.from({ length: 41 }, (_, i) => `Pizza,Large,,,,ITM-${String(1000 + i).padStart(6, '0')},1,,`).join('\n');
    const lots = { ...SNAPSHOT, recipeItems: Array.from({ length: 41 }, (_, i) => ({ id: id(1000 + i), item_code: `ITM-${String(1000 + i).padStart(6, '0')}`,
      item_name: `I${i}`, primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', active: true })) };
    const result = menu(many, lots);
    expect(result.every(r => r.status === 'ERROR')).toBe(true);
    expect(messages(result)[40]).toBe('null: A recipe has at most 40 lines');
    expect(messages(result)[0]).toBe('null: Recipe has errors in row 42');
  });

  it('ALREADY_EXISTS for a recipe in force and for one waiting; NEW after rejected / withdrawn only (no head row in force or waiting)', () => {
    const rows = menu(['Tea,Cup,,,,Cheese,1,,', 'Pizza,Small,,,,Cheese,1,,', 'Pizza,Small,,,,Old,1,,'].join('\n'));
    expect(rows.map(r => r.status)).toEqual(['ALREADY_EXISTS', 'ALREADY_EXISTS', 'ALREADY_EXISTS']);
    expect(messages(rows)[1]).toBe('size: Recipe already exists (v1, waiting for approval); change it on the recipe screen');
    expect(menu('Pizza,Small,,,,Cheese,1,,', { ...SNAPSHOT, recipeHeads: [] }).map(r => r.status)).toEqual(['NEW']);
  });

  it('batch recipes: WIP target, header on the first row, waste %, own item refused, order_types column refused', () => {
    const rows = batch(['Sauce,10,150,Mix well,pizza,Cheese,2,,5', 'sauce,10.000,,,,Dough,1,,'].join('\n'));
    expect(rows.map(r => r.status)).toEqual(['NEW', 'NEW']);
    expect(rows[0]!.command).toEqual({
      kind: 'batch_recipes', target_id: id(42), group_id: id(80), body: {
        base_version_id: null, output_quantity: '10', extra_cost: '150', instructions: 'Mix well',
        lines: [{ item_id: id(40), pack_variant_id: null, quantity: '2', waste_pct: '5' }, { item_id: id(44), pack_variant_id: null, quantity: '1', waste_pct: '0' }],
      },
    });
    expect(messages(batch('Cheese,10,,,,Box,1,,'))).toEqual(['wip_item: ITM-000001 "Cheese" is not a WIP / semi-finished item']);
    expect(messages(batch('Sauce,10,,,,Sauce,1,,'))).toEqual(['stock_item: This is the item being made; a batch recipe cannot contain it']);
    expect(messages(batch('Sauce,,,,,Cheese,1,,'))).toEqual(['output_quantity: A value is required on the recipe\'s first row']);
    expect(messages(batch(['Sauce,10,,,,Cheese,1,,', 'Sauce,12,,,,Box,1,,'].join('\n')))[1]).toMatch(/^output_quantity: Differs from the recipe's first row/);
    expect(messages(batch('Sauce,10,,,,Cheese,1,,100'))[0]).toMatch(/^waste_pct: /);
    expect(() => readCsvTable(`${BATCH_HEADER.trim()},order_types\nSauce,10,,,,Cheese,1,,,`, KIND_COLUMNS.batch_recipes)).toThrow(/Unknown columns: order_types/);
  });

  it('the checksum covers the new parts and leaves the other kinds\' checksums as they were', () => {
    expect(IMPORT_KINDS.slice(7, 9)).toEqual(['menu_recipes', 'batch_recipes']);
    const base = importChecksum('menu_recipes', 'b', 'f', SNAPSHOT);
    for (const part of ['recipeTargets', 'recipeItems', 'recipePacks', 'recipeHeads', 'recipeGroups'] as const) {
      expect(importChecksum('menu_recipes', 'b', 'f', { ...SNAPSHOT, [part]: [] }), part).not.toBe(base);
    }
    expect(SNAPSHOT_PARTS.batch_recipes).not.toContain('recipeTargets');
    // Other kinds read only their own parts: recipe parts do not move their checksum (and the formula is unchanged).
    const items = { items: [{ id: id(1), item_code: 'ITM-1', item_name: 'A', active: true }], units: [] };
    expect(importChecksum('items', 'b', 'f', items)).toBe(importChecksum('items', 'b', 'f', { ...items, ...SNAPSHOT }));
    const formula = createHash('sha256').update(JSON.stringify({ version: 1, kind: 'brands', branch_id: 'b', file_sha256: 'f', state: { brands: [] } })).digest('hex');
    expect(importChecksum('brands', 'b', 'f', { ...SNAPSHOT, brands: [] })).toBe(formula);
  });
});

describe('recipe import commit (contract 3.3)', () => {
  it('saves each NEW recipe once (first row), in file order, with an import key; sets the group after; counts every NEW row', async () => {
    const calls: string[] = [];
    const recipes = {
      save: vi.fn(async (kind: string, target: string, _body: unknown, key: string) => { calls.push(`save ${kind} ${target} ${key.slice(0, 7)}`); return {} as never; }),
      setGroup: vi.fn(async (kind: string, target: string, body: unknown) => { calls.push(`group ${kind} ${target} ${JSON.stringify(body)}`); return { group: null }; }),
    };
    const repository: ImportRepository = {
      loadSnapshot: vi.fn(async () => SNAPSHOT),
      inImportTransaction: async work => work({
        loadSnapshot: async () => SNAPSHOT,
        insertBatch: async batchInput => ({ ...batchInput, id: id(999), branch_id: 'b', actor_user_id: 'u', created_at: 'x' }),
      }),
    };
    const service = new ImportService(repository, { recipes } as unknown as ImportTargets);
    const owner = ctx(['data.import', 'recipe.manage'], 'OWNER');
    const csv = MENU_HEADER + ['Pizza,Large,,,Pizza,Cheese,1,,', ',,Toppings,Extra cheese,,Cheese,1,,', 'Pizza,Large,,,,Box,1,,', 'Tea,Cup,,,,Box,1,,'].join('\n');
    const preview = await service.preview({ kind: 'menu_recipes', file_name: 'r.csv', csv }, owner);
    const batchRow = await service.commit({ kind: 'menu_recipes', file_name: 'r.csv', csv, checksum: preview.checksum }, owner);
    expect(calls).toEqual([`save MENU ${id(1)} import-`, `group MENU ${id(1)} {"group_id":"${id(80)}"}`, `save MENU ${id(6)} import-`]);
    expect(batchRow).toMatchObject({ rows_total: 4, rows_new: 3, rows_skipped: 1 });
    expect(new Set(recipes.save.mock.calls.map(call => call[3])).size).toBe(2);
    // A refused save -> 422 IMPORT_ROW_FAILED with the recipe's first row and the code.
    const { AppError } = await import('../../src/errors.js');
    recipes.save.mockRejectedValueOnce(new AppError(409, 'RECIPE_CYCLE', 'cycle'));
    await expect(service.commit({ kind: 'menu_recipes', file_name: 'r.csv', csv, checksum: preview.checksum }, owner))
      .rejects.toMatchObject({ status: 422, code: 'IMPORT_ROW_FAILED', details: { row: 2, reason: 'RECIPE_CYCLE' } });
  });
});
