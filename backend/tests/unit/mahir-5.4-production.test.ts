import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { ProductionRepository } from '../../src/inventory/application/production-repository.js';
import {
  canReverseProduction, MAX_PRODUCTION_LINES, MAX_PRODUCTION_OUTPUTS, normaliseDraft, plannedMicro, productionCreateSchema, productionEditSchema,
  productionItemsQuerySchema, productionListQuerySchema, productionRevisionSchema, scaleMicro, shareHundredths, splitOutputCosts,
} from '../../src/inventory/domain/production.js';
import { fromMicro } from '../../src/inventory/domain/recipe-totals.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/** Mahir parity slice 5.4, production (docs/engineering/mahir-5.4-production-contract.md 7, backend unit). */
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const line = (n: number, extra: Record<string, unknown> = {}) => ({ item_id: ID(n), quantity: '1', ...extra });
const recipe = (extra: Record<string, unknown> = {}) => ({
  mode: 'RECIPE', recipe_version_id: ID(50), make_quantity: '40', outputs: [{ item_id: ID(1), quantity: '39.5' }],
  lines: [line(10, { recipe_line_no: 1 }), line(11, { recipe_line_no: 2, quantity: '0' })], ...extra,
});
const manual = (extra: Record<string, unknown> = {}) => ({
  mode: 'MANUAL', outputs: [{ item_id: ID(1), quantity: '6', share_pct: '70' }, { item_id: ID(2), quantity: '3', share_pct: '30' }],
  lines: [line(10, { quantity: '10' })], ...extra,
});
const ok = (body: unknown) => productionCreateSchema.safeParse(body).success;

describe('body schemas (contract 4)', () => {
  it('RECIPE: version and make quantity, exactly one output without a share; recipe line numbers; 0 = not used', () => {
    expect(ok(recipe())).toBe(true);
    expect(ok(recipe({ recipe_version_id: undefined }))).toBe(false);
    expect(ok(recipe({ make_quantity: undefined }))).toBe(false);
    expect(ok(recipe({ outputs: [{ item_id: ID(1), share_pct: '100' }] }))).toBe(false);
    expect(ok(recipe({ outputs: [{ item_id: ID(1) }, { item_id: ID(2) }] }))).toBe(false);
    expect(ok(recipe({ outputs: [{ item_id: ID(1), quantity: null }] }))).toBe(true);
    expect(ok(recipe({ finalize: true }))).toBe(true);
    expect(ok(recipe({ finalize: 'yes' }))).toBe(false);
  });

  it('MANUAL: no recipe, no make quantity, no recipe line numbers; 1 … 10 outputs; shares "0.01" … "100", two decimals', () => {
    expect(ok(manual())).toBe(true);
    expect(ok(manual({ recipe_version_id: ID(50) }))).toBe(false);
    expect(ok(manual({ make_quantity: '1' }))).toBe(false);
    expect(ok(manual({ lines: [line(10, { recipe_line_no: 1 })] }))).toBe(false);
    expect(ok(manual({ outputs: [] }))).toBe(false);
    const outputs = (n: number) => Array.from({ length: n }, (_, i) => ({ item_id: ID(100 + i) }));
    expect(ok(manual({ outputs: outputs(MAX_PRODUCTION_OUTPUTS) }))).toBe(true);
    expect(ok(manual({ outputs: outputs(MAX_PRODUCTION_OUTPUTS + 1) }))).toBe(false);
    for (const share of ['0.01', '33.33', '100', '7']) expect(ok(manual({ outputs: [{ item_id: ID(1), share_pct: share }] })), share).toBe(true);
    for (const share of ['0', '0.00', '100.01', '1.234', '-5', '101', 70]) expect(ok(manual({ outputs: [{ item_id: ID(1), share_pct: share }] })), String(share)).toBe(false);
  });

  it('lines 1 … 60, quantity 0 … 100 000 as a decimal string; strict everywhere', () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => line(200 + i));
    expect(ok(manual({ lines: lines(MAX_PRODUCTION_LINES) }))).toBe(true);
    expect(ok(manual({ lines: lines(MAX_PRODUCTION_LINES + 1) }))).toBe(false);
    expect(ok(manual({ lines: [] }))).toBe(false);
    expect(ok(manual({ lines: [line(10, { quantity: '0' })] }))).toBe(true);
    for (const quantity of ['100001', '-1', '1.1234567', 2]) expect(ok(manual({ lines: [line(10, { quantity })] })), String(quantity)).toBe(false);
    expect(ok(manual({ cost: '5' }))).toBe(false);
    expect(ok(manual({ lines: [line(10, { rate: '5' })] }))).toBe(false);
    expect(ok(manual({ outputs: [{ item_id: ID(1), cost: '1' }] }))).toBe(false);
    expect(ok(manual({ mode: 'STORE' }))).toBe(false);
    expect(productionEditSchema.safeParse({ revision: 0, outputs: [{ item_id: ID(1) }], lines: [line(10)], note: null }).success).toBe(true);
    expect(productionEditSchema.safeParse({ revision: -1, outputs: [{ item_id: ID(1) }], lines: [line(10)] }).success).toBe(false);
    expect(productionEditSchema.safeParse({ revision: 0, mode: 'MANUAL', outputs: [{ item_id: ID(1) }], lines: [line(10)] }).success).toBe(false);
    expect(productionRevisionSchema.safeParse({ revision: 2 }).success).toBe(true);
    expect(productionRevisionSchema.safeParse({ revision: '2' }).success).toBe(false);
    expect(productionListQuerySchema.safeParse({ status: 'REVERSED' }).success).toBe(true);
    expect(productionListQuerySchema.safeParse({ status: 'PENDING' }).success).toBe(false);
    expect(productionItemsQuerySchema.safeParse({ mode: 'RECIPE' }).success).toBe(true);
    expect(productionItemsQuerySchema.safeParse({}).success).toBe(false);
  });
});

describe('the draft rules with their own codes (normaliseDraft)', () => {
  const code = (fn: () => unknown) => { try { fn(); return null; } catch (error) { return [(error as { status: number }).status, (error as { code: string }).code]; } };
  const parse = (body: Record<string, unknown>) => productionCreateSchema.parse(body);

  it('an item once among outputs and once among lines (400), never both (409)', () => {
    expect(code(() => normaliseDraft('MANUAL', parse(manual({ outputs: [{ item_id: ID(1), share_pct: '50' }, { item_id: ID(1), share_pct: '50' }] })), false)))
      .toEqual([400, 'DUPLICATE_PRODUCTION_ITEM']);
    expect(code(() => normaliseDraft('MANUAL', parse(manual({ lines: [line(10), line(10)] })), false))).toEqual([400, 'DUPLICATE_PRODUCTION_ITEM']);
    expect(code(() => normaliseDraft('MANUAL', parse(manual({ lines: [line(2)] })), false))).toEqual([409, 'PRODUCTION_INPUT_IS_OUTPUT']);
    expect(code(() => normaliseDraft('RECIPE', parse(recipe({ lines: [line(1, { recipe_line_no: 1 })] })), false))).toEqual([409, 'PRODUCTION_INPUT_IS_OUTPUT']);
  });

  it('shares: total exactly 100.00 when all are given; one output -> 100; missing allowed in a draft, not at Finalize', () => {
    expect(normaliseDraft('MANUAL', parse(manual()), true).outputs.map(o => o.share_pct)).toEqual(['70', '30']);
    expect(code(() => normaliseDraft('MANUAL', parse(manual({ outputs: [{ item_id: ID(1), share_pct: '70' }, { item_id: ID(2), share_pct: '29' }] })), false)))
      .toEqual([400, 'PRODUCTION_SHARES_NOT_100']);
    expect(code(() => normaliseDraft('MANUAL', parse(manual({ outputs: [{ item_id: ID(1), share_pct: '33.33' }, { item_id: ID(2), share_pct: '33.33' },
      { item_id: ID(3), share_pct: '33.34' }] })), false))).toBeNull();
    expect(normaliseDraft('MANUAL', parse(manual({ outputs: [{ item_id: ID(1) }] })), true).outputs[0]!.share_pct).toBe('100');
    expect(code(() => normaliseDraft('MANUAL', parse(manual({ outputs: [{ item_id: ID(1), share_pct: '50' }] })), false))).toEqual([400, 'PRODUCTION_SHARES_NOT_100']);
    const partial = manual({ outputs: [{ item_id: ID(1), share_pct: '70' }, { item_id: ID(2) }] });
    expect(normaliseDraft('MANUAL', parse(partial), false).outputs.map(o => o.share_pct)).toEqual(['70', null]);
    expect(code(() => normaliseDraft('MANUAL', parse(partial), true))).toEqual([400, 'PRODUCTION_SHARES_NOT_100']);
    expect(normaliseDraft('RECIPE', parse(recipe()), true).outputs[0]!.share_pct).toBeNull();
    expect(shareHundredths('33.3')).toBe(3330n);
  });
});

describe('numbers (the database rules)', () => {
  it('cost split: 70 / 30 of 3333.30 -> 2333.31 (output 1 takes the remainder) / 999.99; outputs sum to the total', () => {
    expect(splitOutputCosts(333_330n, ['30'])).toEqual({ first: 233_331n, others: [99_999n] });
    expect(splitOutputCosts(1_000n, ['30'])).toEqual({ first: 700n, others: [300n] });
    const three = splitOutputCosts(1_000n, ['33.33', '33.33']);
    expect(three.first + three.others.reduce((a, b) => a + b, 0n)).toBe(1_000n);
    expect(splitOutputCosts(0n, ['50'])).toEqual({ first: 0n, others: [0n] });
  });

  it('guard: a tiny total split by tiny first share would leave output 1 below 0 (the case the API refuses)', () => {
    // 9 outputs of 11.11 % each round 0.01 up to 0.01 apiece (Rs 0.05 × 11.11 % = 0.0056 -> 0.01): 0.09 > 0.05.
    const split = splitOutputCosts(5n, Array.from({ length: 9 }, () => '11.11'));
    expect(split.first).toBeLessThan(0n);
  });

  it('plan scaling: 6 of 8 = 0.75, 40 of 20 = 200 %; planned = "stock se kam hoga" (waste included) × scale', () => {
    expect(fromMicro(scaleMicro('6', '8'))).toBe('0.750000');
    expect(fromMicro(scaleMicro('40', '20'))).toBe('2.000000');
    expect(fromMicro(scaleMicro('1', '3'))).toBe('0.333333');
    expect(fromMicro(scaleMicro('2', '3'))).toBe('0.666667');
    // 8 kg rice at 2 % waste = 8.16 "stock se kam hoga"; × 2.
    expect(fromMicro(plannedMicro('8.16', scaleMicro('40', '20')))).toBe('16.320000');
    expect(fromMicro(plannedMicro('0.333333', scaleMicro('1', '3')))).toBe('0.111111');
    expect(fromMicro(plannedMicro('3', scaleMicro('6', '8')))).toBe('2.250000');
  });

  it('canReverse uses the finalizer\'s role for new rows; any approval output limits it to Owner / Manager', () => {
    const row = { kind: 'BATCH' as const, status: 'FINALIZED' as const, reversed: false, today: true, byRole: 'KITCHEN', approvalOutput: false };
    expect(canReverseProduction(row, 'KITCHEN', true)).toBe(true);
    expect(canReverseProduction(row, 'KITCHEN', false)).toBe(false);
    expect(canReverseProduction({ ...row, byRole: 'MANAGER' }, 'KITCHEN', true)).toBe(false);
    expect(canReverseProduction({ ...row, approvalOutput: true }, 'STORE_KEEPER', true)).toBe(false);
    expect(canReverseProduction({ ...row, today: false }, 'KITCHEN', true)).toBe(false);
    expect(canReverseProduction({ ...row, today: false, byRole: 'OWNER', approvalOutput: true }, 'MANAGER', true)).toBe(true);
    expect(canReverseProduction({ ...row, status: 'DRAFT' }, 'OWNER', true)).toBe(false);
    expect(canReverseProduction({ ...row, reversed: true }, 'OWNER', true)).toBe(false);
    expect(canReverseProduction({ ...row, kind: 'REVERSAL' }, 'OWNER', true)).toBe(false);
  });
});

describe('production routes through Fastify inject (contract 4)', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
  const ctx = (role: AuthContext['role']) => withRoleDefaults({ userId: 'u-1', role, branchId: 'branch-1' } as AuthContext);

  function setup(auth: AuthContext) {
    const calls: { method: string; args: unknown[] }[] = [];
    const productionRepository = new Proxy({}, {
      get: (_target, method: string) => vi.fn(async (...args: unknown[]) => {
        calls.push({ method, args });
        if (['create', 'finalize', 'reverse'].includes(method)) return { row: { id: ID(9) }, replay: method === 'finalize' };
        if (method === 'list') return { rows: [], next_cursor: null };
        if (method === 'items') return [];
        if (method === 'get') return null;
        return { id: ID(9) };
      }),
    }) as ProductionRepository;
    const unused = new Proxy({}, { get: () => vi.fn() });
    const app = buildApp({
      repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
      stockTransferRepository: unused as never, productionRepository, authProvider: async () => auth,
    });
    apps.push(app);
    return { app, calls };
  }
  const send = (app: FastifyInstance, method: 'POST' | 'PUT', url: string, payload: unknown, key: string | null = 'k-1') =>
    app.inject({ method, url, payload: payload as object, headers: key === null ? {} : { 'idempotency-key': key } });

  it('POST create: 201; the body rules answer before the repository; Idempotency-Key required', async () => {
    const { app, calls } = setup(ctx('MANAGER'));
    expect((await send(app, 'POST', '/api/inventory/productions', manual())).statusCode).toBe(201);
    expect(calls.find(c => c.method === 'create')!.args[1]).toMatchObject({ key: 'k-1', hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const cases: [unknown, number, string][] = [
      [manual({ outputs: [{ item_id: ID(1), share_pct: '70' }, { item_id: ID(2), share_pct: '20' }] }), 400, 'PRODUCTION_SHARES_NOT_100'],
      [manual({ outputs: [{ item_id: ID(1), share_pct: '70' }, { item_id: ID(2) }], finalize: true }), 400, 'PRODUCTION_SHARES_NOT_100'],
      [manual({ lines: [line(10), line(10)] }), 400, 'DUPLICATE_PRODUCTION_ITEM'],
      [manual({ lines: [line(1)] }), 409, 'PRODUCTION_INPUT_IS_OUTPUT'],
      [recipe({ outputs: [{ item_id: ID(1), share_pct: '100' }] }), 400, 'VALIDATION_ERROR'],
    ];
    for (const [body, status, error] of cases) {
      const response = await send(app, 'POST', '/api/inventory/productions', body);
      expect([response.statusCode, response.json().error]).toEqual([status, error]);
    }
    expect((await send(app, 'POST', '/api/inventory/productions', manual(), null)).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(calls.filter(c => c.method === 'create')).toHaveLength(1);
  });

  it('PUT edit, finalize (replay header), cancel, reverse (reason required); a bad id -> 404', async () => {
    const { app, calls } = setup(ctx('OWNER'));
    const edited = await send(app, 'PUT', `/api/inventory/productions/${ID(5)}`, { revision: 1, outputs: [{ item_id: ID(1) }], lines: [line(10)] }, null);
    expect(edited.statusCode).toBe(200);
    expect(calls.find(c => c.method === 'edit')!.args.slice(0, 2)).toEqual([ID(5), { revision: 1, outputs: [{ item_id: ID(1) }], lines: [line(10)] }]);
    const finalized = await send(app, 'POST', `/api/inventory/productions/${ID(5)}/finalize`, { revision: 1 });
    expect([finalized.statusCode, finalized.headers['idempotent-replay']]).toEqual([200, 'true']);
    expect((await send(app, 'POST', `/api/inventory/productions/${ID(5)}/finalize`, { revision: 1 }, null)).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await send(app, 'POST', `/api/inventory/productions/${ID(5)}/cancel`, { revision: 1 }, null)).statusCode).toBe(200);
    expect((await send(app, 'POST', `/api/inventory/productions/${ID(5)}/reverse`, {})).json().error).toBe('REASON_REQUIRED');
    expect((await send(app, 'POST', `/api/inventory/productions/${ID(5)}/reverse`, { reason: 'Wrong count' })).statusCode).toBe(201);
    expect((await send(app, 'POST', '/api/inventory/productions/nope/finalize', { revision: 1 })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `/api/inventory/productions/${ID(5)}` })).json().error).toBe('BATCH_NOT_FOUND');
  });

  it('permissions: Cashier 403 on list; Kitchen (view only by default) 403 on create, items and plan; the PRD-0 routes are gone', async () => {
    const cashier = setup(ctx('CASHIER')).app;
    expect((await cashier.inject({ method: 'GET', url: '/api/inventory/productions' })).statusCode).toBe(403);
    const kitchen = setup(ctx('KITCHEN')).app;
    expect((await kitchen.inject({ method: 'GET', url: '/api/inventory/productions' })).statusCode).toBe(200);
    expect((await send(kitchen, 'POST', '/api/inventory/productions', manual())).statusCode).toBe(403);
    expect((await kitchen.inject({ method: 'GET', url: '/api/inventory/production-items?mode=MANUAL' })).statusCode).toBe(403);
    expect((await kitchen.inject({ method: 'GET', url: `/api/inventory/production-plan?item_id=${ID(1)}&make_quantity=1` })).statusCode).toBe(403);
    const owner = setup(ctx('OWNER')).app;
    for (const url of ['/api/inventory/batches', '/api/inventory/batch-items', `/api/inventory/batches/${ID(5)}`]) {
      expect((await owner.inject({ method: 'GET', url })).statusCode, url).toBe(404);
    }
    expect((await send(owner, 'POST', '/api/inventory/batches', { item_id: ID(1), quantity: '1' })).statusCode).toBe(404);
  });
});
