import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { RecipeRepository } from '../../src/inventory/application/recipe-repository.js';
import {
  batchCost, batchHeaderChanged, batchLineRate, batchRecipeSaveSchema, batchUnitCosts, diffCounts, diffLines, MAX_BATCH_COST_DEPTH, RECIPE_TARGET_KINDS,
  recipeListQuerySchema, sameBatchHeader, sameLines, saveRows, type BatchCostSource, type RecipeLine,
} from '../../src/inventory/domain/recipe.js';
import { recipeChangeNeededFacts } from '../../src/inventory/domain/recipe-events.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/** Mahir parity slice 5.3, batch recipe (docs/engineering/mahir-5.3-batch-recipe-contract.md 6, backend unit). */
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const body = (extra: Record<string, unknown> = {}, line: Record<string, unknown> = {}) => ({
  base_version_id: null, output_quantity: '20', lines: [{ item_id: ID(1), pack_variant_id: null, quantity: '8', ...line }], ...extra,
});
const ok = (extra?: Record<string, unknown>, line?: Record<string, unknown>) => batchRecipeSaveSchema.safeParse(body(extra, line)).success;

describe('batch body schema (contract 3)', () => {
  it('defaults: waste "0", extra cost "0", instructions null', () => {
    const parsed = batchRecipeSaveSchema.parse(body());
    expect(parsed).toMatchObject({ output_quantity: '20', extra_cost: '0', instructions: null });
    expect(parsed.lines[0]!.waste_pct).toBe('0');
  });

  it('output quantity: > 0, ≤ 100 000, up to 6 decimals, a string', () => {
    for (const good of ['20', '0.5', '100000', '1.123456']) expect(ok({ output_quantity: good }), good).toBe(true);
    for (const bad of ['0', '100000.1', '1.1234567', 20, '-1', '']) expect(ok({ output_quantity: bad }), String(bad)).toBe(false);
    expect(batchRecipeSaveSchema.safeParse({ base_version_id: null, lines: body().lines }).success).toBe(false);
  });

  it('extra cost: "0" … "10000000", up to two decimals', () => {
    for (const good of ['0', '150', '150.5', '150.50', '10000000']) expect(ok({ extra_cost: good }), good).toBe(true);
    for (const bad of ['10000000.01', '1.234', '-1', 150, 'Rs 5']) expect(ok({ extra_cost: bad }), String(bad)).toBe(false);
  });

  it('waste %: 0 / 99.99 allowed; 100, "1.234", negative, a number refused', () => {
    for (const good of ['0', '2', '2.5', '99.99']) expect(ok({}, { waste_pct: good }), good).toBe(true);
    for (const bad of ['100', '1.234', '-1', 2, '']) expect(ok({}, { waste_pct: bad }), String(bad)).toBe(false);
  });

  it('instructions: line breaks kept ("\\r\\n" -> "\\n"), trimmed, blank -> null; control characters and > 2 000 refused', () => {
    const parse = (instructions: unknown) => batchRecipeSaveSchema.parse(body({ instructions })).instructions;
    expect(parse('  Doodh garam karein\r\nPhir cheeni  ')).toBe('Doodh garam karein\nPhir cheeni');
    expect(parse('Step 1\n\nStep 2')).toBe('Step 1\n\nStep 2');
    expect(parse('   ')).toBeNull();
    expect(parse(null)).toBeNull();
    expect(parse('x'.repeat(2000))).toHaveLength(2000);
    for (const bad of ['tab\there', 'bell\u0007', 'bidi\u202e', 'sep\u2028x', 'x'.repeat(2001), 5]) {
      expect(ok({ instructions: bad }), JSON.stringify(bad)).toBe(false);
    }
  });

  it('strict: order_types on a line and uses_no_stock refused; 0 lines and 41 lines refused', () => {
    expect(ok({}, { order_types: null })).toBe(false);
    expect(ok({}, { order_types: ['TAKEAWAY'] })).toBe(false);
    expect(ok({ uses_no_stock: true })).toBe(false);
    expect(ok({ lines: [] })).toBe(false);
    expect(ok({ lines: Array.from({ length: 41 }, (_, i) => ({ item_id: ID(i + 1), pack_variant_id: null, quantity: '1' })) })).toBe(false);
  });

  it('saveRows: batch lines carry waste and no order types; menu lines the reverse', () => {
    expect(saveRows(batchRecipeSaveSchema.parse(body({ extra_cost: '50' }, { waste_pct: '2' })))).toEqual({
      lines: [{ item_id: ID(1), pack_variant_id: null, quantity: '8', order_types: null, waste_pct: '2' }],
      batch: { output_quantity: '20', extra_cost: '50', instructions: null },
    });
    expect(saveRows({ base_version_id: null, lines: [{ item_id: ID(1), pack_variant_id: null, quantity: '1', order_types: ['TAKEAWAY'] }] })).toEqual({
      lines: [{ item_id: ID(1), pack_variant_id: null, quantity: '1', order_types: ['TAKEAWAY'], waste_pct: null }], batch: null,
    });
  });

  it('list query: kind BATCH; department_id with BATCH -> refused', () => {
    expect(recipeListQuerySchema.parse({ kind: 'BATCH' }).kind).toBe('BATCH');
    expect(recipeListQuerySchema.safeParse({ kind: 'BATCH', department_id: ID(1) }).success).toBe(false);
    expect(recipeListQuerySchema.safeParse({ kind: 'SIZE', department_id: ID(1) }).success).toBe(true);
  });
});

describe('comparisons with waste % and the batch header (contract 3)', () => {
  const plain = (waste: string | null) => [{ item_id: ID(1), pack_variant_id: null, quantity: '8', order_types: null, waste_pct: waste }];

  it('sameLines compares waste % as decimals (null = null)', () => {
    expect(sameLines(plain('2'), plain('2.00'))).toBe(true);
    expect(sameLines(plain(null), plain(null))).toBe(true);
    expect(sameLines(plain('2'), plain('3'))).toBe(false);
    expect(sameLines(plain('0'), plain(null))).toBe(false);
  });

  it('diffLines: a waste-only change is a changed line with before / after waste', () => {
    const rl = (waste: string): RecipeLine => ({
      line_no: 1, item_id: ID(1), item_code: 'ITM-1', item_name: 'Doodh', item_type: 'RAW_MATERIAL', base_uom: 'kg', pack_variant_id: null,
      pack_label: null, quantity: '8', conversion_factor: '1', quantity_base: '8', order_types: null, waste_pct: waste,
      quantity_stock_base: String(8 * (1 + Number(waste) / 100)),
    });
    expect(diffLines([rl('2')], [rl('2.00')])).toEqual([]);
    const diff = diffLines([rl('3')], [rl('2')]);
    expect(diff).toEqual([expect.objectContaining({ before_base: '8', after_base: '8', before_waste_pct: '2', after_waste_pct: '3' })]);
    expect(diffCounts(diff)).toEqual({ lines_added: 0, lines_removed: 0, lines_changed: 1 });
  });

  it('sameBatchHeader: output and extra cost as decimals, instructions as text', () => {
    const header = { output_quantity: '20', extra_cost: '0', instructions: null };
    expect(sameBatchHeader(header, { output_quantity: '20.000000', extra_cost: '0.00', instructions: null })).toBe(true);
    expect(sameBatchHeader(header, { ...header, output_quantity: '21' })).toBe(false);
    expect(sameBatchHeader(header, { ...header, extra_cost: '50' })).toBe(false);
    expect(sameBatchHeader(header, { ...header, instructions: 'Stir' })).toBe(false);
  });

  it('a header-only change is not unchanged (lines equal, header differs); header_changed of a change row', () => {
    const header = { output_quantity: '20', extra_cost: '0', instructions: null };
    expect(sameLines(plain('2'), plain('2')) && sameBatchHeader({ ...header, extra_cost: '100' }, header)).toBe(false);
    expect(batchHeaderChanged({ ...header, extra_cost: '100' }, header)).toBe(true);
    expect(batchHeaderChanged(header, { ...header })).toBe(false);
    expect(batchHeaderChanged(header, null)).toBe(true);
    expect(batchHeaderChanged(null, null)).toBe(false);
  });
});

describe('batch cost (contract 1.5, 3)', () => {
  it('unit cost = (line costs + extra) ÷ output; one unpriced line -> null; extra only', () => {
    expect(batchCost([816, 200], 100, 20)).toEqual({ total: 1116, unit: 55.8 });
    expect(batchCost([816, null], 100, 20)).toBeNull();
    expect(batchCost([], 500, 10)).toEqual({ total: 500, unit: 50 });
  });

  const source = (output: number, extra: number, lines: BatchCostSource['lines']): BatchCostSource => ({ output_quantity: output, extra_cost: extra, lines });
  const raw = (item: string, quantity: number, rate: number | null) => ({ item_id: item, quantity_stock_base: quantity, is_wip: false, own_rate: rate });
  const wip = (item: string, quantity: number) => ({ item_id: item, quantity_stock_base: quantity, is_wip: true, own_rate: null });

  it('nested: a WIP line costs its own batch unit cost; no batch recipe in force -> null; each item loaded once (memo)', async () => {
    const graph: Record<string, BatchCostSource> = {
      A: source(10, 0, [raw('milk', 10, 200), wip('B', 2)]),
      B: source(4, 40, [raw('sugar', 2, 100)]),
      C: source(1, 0, [wip('A', 1), wip('B', 1)]),
      D: source(1, 0, [wip('NONE', 1)]),
    };
    const loaded: string[] = [];
    const load = vi.fn(async (ids: string[]) => {
      loaded.push(...ids);
      return new Map(ids.filter(id => graph[id]).map(id => [id, graph[id]!]));
    });
    const costs = await batchUnitCosts(['A', 'C', 'D', 'A'], load);
    // B = (2 × 100 + 40) ÷ 4 = 60; A = (10 × 200 + 2 × 60) ÷ 10 = 212; C = 212 + 60.
    expect(costs.get('A')).toBeCloseTo(212, 10);
    expect(costs.get('C')).toBeCloseTo(272, 10);
    expect(costs.get('D')).toBeNull();
    expect([...loaded].sort()).toEqual(['A', 'B', 'C', 'D', 'NONE']);
    expect(new Set(loaded).size).toBe(loaded.length);
  });

  it('one rate rule (batchLineRate): WIP -> batch unit cost, else its own rate; other -> own rate (PKQ-313)', async () => {
    const unit = vi.fn(() => 60);
    expect(batchLineRate(true, 999, unit)).toEqual({ rate: 60, source: 'BATCH_RECIPE' });
    expect(batchLineRate(true, 999, () => null)).toEqual({ rate: 999, source: 'OWN' });
    expect(batchLineRate(true, null, () => null)).toBeNull();
    expect(batchLineRate(false, 12.5, unit)).toEqual({ rate: 12.5, source: 'OWN' });
    expect(batchLineRate(false, null, unit)).toBeNull();
    expect(unit).toHaveBeenCalledTimes(1);
    // The nested cost follows the same rule: a WIP line without a batch recipe costs its own rate.
    const costs = await batchUnitCosts(['X'], async ids =>
      new Map(ids.filter(id => id === 'X').map(id => [id, source(1, 0, [{ item_id: 'W', quantity_stock_base: 1, is_wip: true, own_rate: 5 }])])));
    expect(costs.get('X')).toBe(5);
  });

  it('depth limit: a chain deeper than the limit has no rate; within it, it is priced', async () => {
    const chain = (length: number) => {
      const graph = new Map<string, BatchCostSource>();
      for (let i = 0; i < length; i += 1) {
        graph.set(`W${i}`, source(1, 0, [i === length - 1 ? raw('base', 1, 10) : wip(`W${i + 1}`, 1)]));
      }
      return async (ids: string[]) => new Map(ids.filter(id => graph.has(id)).map(id => [id, graph.get(id)!]));
    };
    expect((await batchUnitCosts(['W0'], chain(MAX_BATCH_COST_DEPTH))).get('W0')).toBe(10);
    expect((await batchUnitCosts(['W0'], chain(MAX_BATCH_COST_DEPTH + 1))).get('W0')).toBeNull();
  });
});

describe('kinds and notification facts', () => {
  it('RECIPE_TARGET_KINDS and the facts enum gain BATCH', () => {
    expect([...RECIPE_TARGET_KINDS]).toEqual(['SIZE', 'ADDON', 'BATCH']);
    const facts = {
      version_id: ID(1), target_kind: 'BATCH', item_name: 'Kheer base', size_name: 'Batch recipe', version_no: 2, proposed_by_name: 'Ali',
      proposed_role: 'MANAGER', lines_added: 0, lines_removed: 0, lines_changed: 0, change_note: 'More sugar',
    };
    expect(recipeChangeNeededFacts.safeParse(facts).success).toBe(true);
    expect(recipeChangeNeededFacts.safeParse({ ...facts, target_kind: 'WIP' }).success).toBe(false);
  });
});

describe('batch recipe routes through Fastify inject (contract 3)', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const ctx = (role: AuthContext['role']) => withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);

  function setup(auth: AuthContext) {
    const calls: { method: string; args: unknown[] }[] = [];
    const recipeRepository = new Proxy({}, {
      get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
        calls.push({ method, args });
        if (method === 'save') return { result: { outcome: 'ACTIVE' }, replay: false };
        if (method === 'versions') return { rows: [], next_cursor: null };
        return { recipe_id: null };
      }),
    }) as RecipeRepository;
    const unused = new Proxy({}, { get: () => vi.fn() });
    const app = buildApp({
      repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
      stockTransferRepository: unused as never, recipeRepository, authProvider: async () => auth,
    });
    apps.push(app);
    return { app, calls };
  }
  const put = (app: FastifyInstance, payload: unknown, id = ID(7)) =>
    app.inject({ method: 'PUT', url: `/api/inventory/batch-recipes/${id}`, payload: payload as object, headers: { 'idempotency-key': 'k-1' } });

  it('PUT passes the BATCH reference and the parsed batch body; GET detail / versions pass BATCH', async () => {
    const { app, calls } = setup(ctx('OWNER'));
    expect((await put(app, body({ extra_cost: '50' }, { waste_pct: '2' }))).statusCode).toBe(200);
    const save = calls.find(c => c.method === 'save')!;
    expect(save.args[0]).toEqual({ kind: 'BATCH', id: ID(7) });
    expect(save.args[1]).toMatchObject({ output_quantity: '20', extra_cost: '50', lines: [{ waste_pct: '2' }] });
    expect((await app.inject({ method: 'GET', url: `/api/inventory/batch-recipes/${ID(7)}` })).statusCode).toBe(200);
    expect(calls.find(c => c.method === 'detail')!.args[0]).toEqual({ kind: 'BATCH', id: ID(7) });
    expect((await app.inject({ method: 'GET', url: `/api/inventory/batch-recipes/${ID(7)}/versions` })).statusCode).toBe(200);
    expect(calls.find(c => c.method === 'versions')!.args[0]).toEqual({ kind: 'BATCH', id: ID(7) });
    // The menu routes still pass MENU and the menu body.
    await app.inject({ method: 'GET', url: `/api/inventory/recipes/${ID(8)}` });
    expect(calls.filter(c => c.method === 'detail')[1]!.args[0]).toEqual({ kind: 'MENU', id: ID(8) });
  });

  it('400 VALIDATION_ERROR for a menu body (order_types, uses_no_stock, no output) or 0 lines; 400 DUPLICATE_RECIPE_ITEM; 404 for a bad id', async () => {
    const { app, calls } = setup(ctx('OWNER'));
    for (const payload of [body({}, { order_types: null }), body({ uses_no_stock: true }), body({ lines: [] }),
      { base_version_id: null, lines: body().lines }]) {
      const response = await put(app, payload);
      expect([response.statusCode, response.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    }
    const twice = await put(app, body({ lines: [body().lines[0], body().lines[0]] }));
    expect([twice.statusCode, twice.json().error, twice.json().lines]).toEqual([400, 'DUPLICATE_RECIPE_ITEM', [0, 1]]);
    const bad = await put(app, body(), 'not-a-uuid');
    expect([bad.statusCode, bad.json().error]).toEqual([404, 'RECIPE_TARGET_NOT_FOUND']);
    expect(calls.some(c => c.method === 'save')).toBe(false);
  });

  it('permissions: a Cashier (no recipe.manage) gets 403 on PUT', async () => {
    const { app } = setup(ctx('CASHIER'));
    const response = await put(app, body());
    expect(response.statusCode).toBe(403);
  });
});
