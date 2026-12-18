import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { WastageRepository } from '../../src/inventory/application/wastage-repository.js';
import {
  centsText, DEFAULT_FOOD_ORDER_TYPE, isWastageDecider, lineCostCents, MAX_FOOD_PLATES, selfApproves, wastageCreateSchema,
  wastageDecisionSchema, wastageExportQuerySchema, wastageListQuerySchema, wastagePreviewQuerySchema,
} from '../../src/inventory/domain/wastage.js';
import { fromMicro, recipeTotals, toMicro } from '../../src/inventory/domain/recipe-totals.js';
import { wastageNeededFacts, wastageResolvedFacts } from '../../src/inventory/domain/wastage-events.js';
import { OUTFLOW_BELOW_ZERO_ALLOWED } from '../../src/inventory/persistence/outflow-stock.js';
import {
  ALL_PERMISSION_CODES, KITCHEN_STARTING_CODES, PERMISSION_CATALOG, STORE_KEEPER_STARTING_CODES, STORE_KEEPER_WASTAGE_CODES,
} from '../../src/identity/domain/permissions.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/** Mahir parity slice 5.5, wastage (docs/engineering/mahir-5.5-wastage-contract.md, backend unit). */
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const raw = (extra: Record<string, unknown> = {}) => ({ kind: 'RAW', item_id: ID(1), quantity: '2', reason: 'SPOILED', ...extra });
const food = (extra: Record<string, unknown> = {}) => ({ kind: 'FOOD', menu_item_size_id: ID(2), quantity: '3', reason: 'DROPPED', ...extra });
const ok = (body: unknown) => wastageCreateSchema.safeParse(body).success;

describe('create body (contract 4)', () => {
  it('RAW / WIP name an item (pack optional), never a size or order type', () => {
    expect(ok(raw())).toBe(true);
    expect(ok(raw({ kind: 'WIP', pack_variant_id: ID(3), location_id: ID(4) }))).toBe(true);
    expect(ok(raw({ item_id: undefined }))).toBe(false);
    expect(ok(raw({ menu_item_size_id: ID(2) }))).toBe(false);
    expect(ok(raw({ order_type: 'DINE_IN' }))).toBe(false);
    expect(ok(raw({ quantity: '0' }))).toBe(false);
    expect(ok(raw({ quantity: 2 }))).toBe(false);
  });

  it('FOOD: a size, whole plates 1 … 1 000, no item / pack; order type optional', () => {
    expect(ok(food())).toBe(true);
    expect(ok(food({ order_type: 'TAKEAWAY' }))).toBe(true);
    expect(ok(food({ quantity: String(MAX_FOOD_PLATES) }))).toBe(true);
    for (const bad of ['1.5', '0', String(MAX_FOOD_PLATES + 1), '2.000001']) expect(ok(food({ quantity: bad })), bad).toBe(false);
    expect(ok(food({ quantity: '2.000000' }))).toBe(true);
    expect(ok(food({ menu_item_size_id: undefined }))).toBe(false);
    expect(ok(food({ item_id: ID(1) }))).toBe(false);
    expect(ok(food({ pack_variant_id: ID(3) }))).toBe(false);
    expect(ok(food({ order_type: 'PICKUP' }))).toBe(false);
    expect(DEFAULT_FOOD_ORDER_TYPE).toBe('DINE_IN');
  });

  it('strict; reason from the fixed list; note as text or null', () => {
    expect(ok(raw({ cost: '5' }))).toBe(false);
    expect(ok(raw({ reason: 'STOLEN' }))).toBe(false);
    expect(ok(raw({ note: null }))).toBe(true);
    expect(ok(raw({ note: 5 }))).toBe(false);
  });

  it('decision: APPROVE / REJECT, strict; preview the "what" fields only', () => {
    expect(wastageDecisionSchema.safeParse({ decision: 'APPROVE' }).success).toBe(true);
    expect(wastageDecisionSchema.safeParse({ decision: 'REJECT', note: 'x' }).success).toBe(true);
    expect(wastageDecisionSchema.safeParse({ decision: 'MAYBE' }).success).toBe(false);
    expect(wastageDecisionSchema.safeParse({ decision: 'APPROVE', extra: 1 }).success).toBe(false);
    expect(wastagePreviewQuerySchema.safeParse({ kind: 'RAW', item_id: ID(1), quantity: '1' }).success).toBe(true);
    expect(wastagePreviewQuerySchema.safeParse({ kind: 'RAW', item_id: ID(1), quantity: '1', reason: 'SPOILED' }).success).toBe(false);
  });

  it('list / export queries: strict, limit capped', () => {
    expect(wastageListQuerySchema.safeParse({}).success).toBe(true);
    expect(wastageListQuerySchema.safeParse({ limit: '201' }).success).toBe(false);
    expect(wastageListQuerySchema.safeParse({ bogus: '1' }).success).toBe(false);
    expect(wastageExportQuerySchema.safeParse({ limit: '5' }).success).toBe(false);
  });
});

describe('rules (contract 1, D-3, D-4)', () => {
  it('only Owner / Manager decide; they self-approve only with wastage.approve', () => {
    expect(['OWNER', 'MANAGER'].every(isWastageDecider)).toBe(true);
    expect(['KITCHEN', 'STORE_KEEPER', 'CASHIER', 'STATION'].some(isWastageDecider)).toBe(false);
    expect(selfApproves('MANAGER', true)).toBe(true);
    expect(selfApproves('MANAGER', false)).toBe(false);
    expect(selfApproves('STORE_KEEPER', true)).toBe(false);
  });

  it('line cost: round(quantity × round(rate, 6), 2)', () => {
    expect(centsText(lineCostCents('2', '100.1234565'))).toBe('200.25');
    expect(centsText(lineCostCents('0.5', '3'))).toBe('1.50');
    expect(centsText(lineCostCents('0.001', '4'))).toBe('0.00');
    expect(centsText(lineCostCents('0.003', '1.666667'))).toBe('0.01');
  });

  it('recipeTotals: lines not fitting the order type skipped, summed per item × multiplier, zeros dropped', () => {
    const totals = recipeTotals([
      { lines: [
        { itemId: 'cheese', quantityBase: '0.18', orderTypes: null },
        { itemId: 'box', quantityBase: '1', orderTypes: ['TAKEAWAY'] },
        { itemId: 'plate', quantityBase: '1', orderTypes: ['DINE_IN'] },
        { itemId: 'zero', quantityBase: '0', orderTypes: null },
      ], multiplier: 2 },
      { lines: [{ itemId: 'cheese', quantityBase: '0.05', orderTypes: null }], multiplier: 3 },
    ], 'TAKEAWAY');
    expect(Object.fromEntries([...totals].map(([k, v]) => [k, fromMicro(v)]))).toEqual({ cheese: '0.510000', box: '2.000000' });
    expect(toMicro('1.5')).toBe(1_500_000n);
  });

  it('below zero (owner card Q-2): the one shared switch is at the contract default "allow"', () => {
    expect(OUTFLOW_BELOW_ZERO_ALLOWED).toBe(true);
  });

  it('notification facts: strict, never a value or a note', () => {
    const facts = {
      wastage_id: ID(1), wastage_number: 'WST-000001', kind: 'FOOD', item_name: 'Pizza', size_name: 'Medium', quantity: '2', unit: 'plate',
      location_name: 'Kitchen', reason: 'BURNT', recorded_by_name: 'Ali',
    };
    expect(wastageNeededFacts.safeParse(facts).success).toBe(true);
    expect(wastageNeededFacts.safeParse({ ...facts, value: '100.00' }).success).toBe(false);
    expect(wastageNeededFacts.safeParse({ ...facts, note: 'x' }).success).toBe(false);
    expect(wastageNeededFacts.safeParse({ ...facts, wastage_number: 'W-1' }).success).toBe(false);
    expect(wastageResolvedFacts.safeParse({ wastage_id: ID(1), outcome: 'APPROVED', by_name: null, at: '2026-12-18T10:00:00.000Z' }).success).toBe(true);
    expect(wastageResolvedFacts.safeParse({ wastage_id: ID(1), outcome: 'PENDING', by_name: null, at: '2026-12-18T10:00:00.000Z' }).success).toBe(false);
  });

  it('permissions: three codes in the catalog; Kitchen and Store Keeper start with view + record, never approve', () => {
    const wastage = PERMISSION_CATALOG.filter(d => d.code.startsWith('wastage.'));
    expect(wastage.map(d => [d.code, d.requires])).toEqual([
      ['wastage.view', ['location.view', 'item.view']], ['wastage.record', ['wastage.view']], ['wastage.approve', ['wastage.view']],
    ]);
    expect(ALL_PERMISSION_CODES).toContain('wastage.approve');
    for (const codes of [KITCHEN_STARTING_CODES, STORE_KEEPER_STARTING_CODES, STORE_KEEPER_WASTAGE_CODES]) {
      expect(codes).toEqual(expect.arrayContaining(['wastage.view', 'wastage.record']));
      expect(codes).not.toContain('wastage.approve');
    }
  });
});

describe('wastage routes through Fastify inject (contract 4)', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const ctx = (role: AuthContext['role']) => withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);

  function setup(auth: AuthContext) {
    const calls: { method: string; args: unknown[] }[] = [];
    const wastageRepository = new Proxy({}, {
      get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
        calls.push({ method, args });
        if (method === 'create' || method === 'decide') return { row: { id: ID(9) }, replay: false };
        if (method === 'list') return { rows: [], next_cursor: null };
        if (method === 'exportRows') return [];
        return {};
      }),
    }) as WastageRepository;
    const unused = new Proxy({}, { get: () => vi.fn() });
    const app = buildApp({
      repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
      stockTransferRepository: unused as never, wastageRepository, authProvider: async () => auth,
    });
    apps.push(app);
    return { app, calls };
  }
  const post = (app: FastifyInstance, url: string, payload: unknown) =>
    app.inject({ method: 'POST', url, payload: payload as object, headers: { 'idempotency-key': 'k-1' } });

  it('POST create: 201 with the parsed body; OTHER without a note (blank counts as none) -> 400 WASTAGE_NOTE_REQUIRED', async () => {
    const { app, calls } = setup(ctx('STORE_KEEPER'));
    const created = await post(app, '/api/inventory/wastage', raw({ note: '  ' }));
    expect(created.statusCode).toBe(201);
    expect(calls.find(c => c.method === 'create')!.args[0]).toMatchObject({ kind: 'RAW', item_id: ID(1), note: null });
    for (const note of [undefined, null, '   ']) {
      const response = await post(app, '/api/inventory/wastage', raw({ reason: 'OTHER', note }));
      expect([response.statusCode, response.json().error]).toEqual([400, 'WASTAGE_NOTE_REQUIRED']);
    }
    const bad = await post(app, '/api/inventory/wastage', food({ quantity: '1.5' }));
    expect([bad.statusCode, bad.json().error]).toEqual([400, 'VALIDATION_ERROR']);
    expect(calls.filter(c => c.method === 'create')).toHaveLength(1);
  });

  it('POST decision: REJECT needs a note; APPROVE does not; a bad id -> 404', async () => {
    const { app, calls } = setup(ctx('MANAGER'));
    const reject = await post(app, `/api/inventory/wastage/${ID(5)}/decision`, { decision: 'REJECT' });
    expect([reject.statusCode, reject.json().error]).toEqual([400, 'WASTAGE_NOTE_REQUIRED']);
    expect((await post(app, `/api/inventory/wastage/${ID(5)}/decision`, { decision: 'APPROVE' })).statusCode).toBe(200);
    expect(calls.find(c => c.method === 'decide')!.args.slice(0, 2)).toEqual([ID(5), { decision: 'APPROVE', note: null }]);
    const missing = await post(app, '/api/inventory/wastage/nope/decision', { decision: 'APPROVE' });
    expect(missing.statusCode).toBe(404);
  });

  it('permissions: Cashier 403 on list, create and preview; Kitchen 403 on decision', async () => {
    const cashier = setup(ctx('CASHIER')).app;
    expect((await cashier.inject({ method: 'GET', url: '/api/inventory/wastage' })).statusCode).toBe(403);
    expect((await post(cashier, '/api/inventory/wastage', raw())).statusCode).toBe(403);
    const preview = await cashier.inject({ method: 'GET', url: `/api/inventory/wastage/preview?kind=RAW&item_id=${ID(1)}&quantity=1` });
    expect([preview.statusCode, preview.json().error]).toEqual([403, 'FORBIDDEN']);
    const kitchen = setup(ctx('KITCHEN')).app;
    expect((await post(kitchen, `/api/inventory/wastage/${ID(5)}/decision`, { decision: 'APPROVE' })).statusCode).toBe(403);
  });

  it('export: CSV with a BOM; value columns only with purchase.view', async () => {
    const owner = setup(ctx('OWNER')).app;
    const ownerCsv = await owner.inject({ method: 'GET', url: '/api/inventory/wastage/export.csv' });
    expect(ownerCsv.statusCode).toBe(200);
    expect(ownerCsv.body.startsWith('\uFEFF')).toBe(true);
    expect(ownerCsv.body.split('\r\n')[0]).toContain('value,value_is_estimate');
    const keeper = setup(ctx('STORE_KEEPER')).app;
    const keeperCsv = await keeper.inject({ method: 'GET', url: '/api/inventory/wastage/export.csv' });
    expect(keeperCsv.statusCode).toBe(200);
    expect(keeperCsv.body.split('\r\n')[0]).not.toContain('value');
  });
});
