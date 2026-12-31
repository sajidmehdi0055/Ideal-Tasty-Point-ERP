import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { StockAdjustmentRepository } from '../../src/inventory/application/stock-adjustment-repository.js';
import {
  adjustmentCreateSchema, adjustmentExportQuerySchema, adjustmentLineQuerySchema, adjustmentListQuerySchema, adjustmentNumber, adjustmentRejectSchema,
  countsAtOnce, isAdjustmentDecider, ledgerText, reasonCreateSchema, reasonUpdateSchema,
  type AdjustmentDocument, type AdjustmentLineRow, type AdjustmentSummary,
} from '../../src/inventory/domain/stock-adjustment.js';
import { adjustmentNeededFacts, adjustmentResolvedFacts } from '../../src/inventory/domain/stock-adjustment-events.js';
import { mapAdjustmentGuard } from '../../src/inventory/persistence/stock-adjustment.js';
import { AppError } from '../../src/errors.js';
import {
  KITCHEN_STARTING_CODES, OWNER_ONLY_CODES, PERMISSION_CATALOG, STORE_KEEPER_ADJUSTMENT_CODES, STORE_KEEPER_STARTING_CODES,
} from '../../src/identity/domain/permissions.js';
import { definitionOf, PAYLOAD_ALLOW_LIST } from '../../src/notifications/domain/templates.js';
import { NOTIFICATION_ACTION_ROUTES } from '../../src/notifications/api/action-audit.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/** Mahir parity slice 4.6, stock adjustment (docs/engineering/mahir-4.6-adjustment-contract.md, backend unit). */
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BASE = '/api/inventory/stock-adjustments';
const lineOf = (extra: Record<string, unknown> = {}) => ({ item_id: ID(1), direction: 'DOWN', quantity: '2', reason_id: ID(2), ...extra });
const body = (lines: unknown[] = [lineOf()], extra: Record<string, unknown> = {}) => ({ location_id: ID(3), lines, ...extra });
const ok = (value: unknown) => adjustmentCreateSchema.safeParse(value).success;

describe('bodies and queries (contract 5)', () => {
  it('create: one location, 1 … 100 lines; quantity a decimal string > 0 … 100 000; strict', () => {
    expect(ok(body())).toBe(true);
    expect(ok(body([lineOf({ pack_variant_id: ID(4), direction: 'UP', note: 'Mila' }), lineOf()]))).toBe(true);
    expect(ok(body(Array.from({ length: 100 }, () => lineOf())))).toBe(true);
    expect(ok(body(Array.from({ length: 101 }, () => lineOf())))).toBe(false);
    expect(ok(body([]))).toBe(false);
    for (const quantity of ['0', '-1', '100000.000001', '1.0000001', 2, '1e3']) expect(ok(body([lineOf({ quantity })])), String(quantity)).toBe(false);
    expect(ok(body([lineOf({ quantity: '100000' })]))).toBe(true);
    expect(ok(body([lineOf({ direction: 'BOTH' })]))).toBe(false);
    expect(ok(body([lineOf({ reason_id: undefined })]))).toBe(false);
    expect(ok(body([lineOf({ value: '5' })]))).toBe(false);
    expect(ok(body([lineOf()], { status: 'POSTED' }))).toBe(false);
    expect(ok({ lines: [lineOf()] })).toBe(false);
  });

  it('a note: none when absent, null or blank; else trimmed plain text 1 … 500 without hidden characters', () => {
    const note = (value: unknown) => adjustmentCreateSchema.parse(body([lineOf({ note: value })])).lines[0]!.note;
    expect([note(undefined), note(null), note('   '), note(' Chai ke liye ')]).toEqual([null, null, null, 'Chai ke liye']);
    expect(note('x'.repeat(500))).toHaveLength(500);
    for (const bad of ['x'.repeat(501), 'a\nb', `a ${String.fromCodePoint(0x202e)} b`, 5]) expect(ok(body([lineOf({ note: bad })]))).toBe(false);
  });

  it('reject: a reason of 3 … 200 characters, strict', () => {
    expect(adjustmentRejectSchema.parse({ reason: '  Ginti dobara karo ' })).toEqual({ reason: 'Ginti dobara karo' });
    for (const bad of [{}, { reason: 'no' }, { reason: 'x'.repeat(201) }, { reason: 'theek', decision: 'REJECT' }]) {
      expect(adjustmentRejectSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('reasons: name 1 … 60, a direction; a change names at least one field', () => {
    expect(reasonCreateSchema.parse({ name: '  Chooha  kha gaya ', direction: 'DOWN' })).toEqual({ name: 'Chooha kha gaya', direction: 'DOWN' });
    for (const bad of [{ name: '', direction: 'UP' }, { name: 'x'.repeat(61), direction: 'UP' }, { name: 'x' }, { name: 'x', direction: 'SIDE' },
      { name: 'x', direction: 'UP', active: false }]) expect(reasonCreateSchema.safeParse(bad).success).toBe(false);
    expect(reasonUpdateSchema.safeParse({ active: false }).success).toBe(true);
    expect(reasonUpdateSchema.safeParse({ sort_order: 15, note_required: true, name: 'Naya' }).success).toBe(true);
    for (const bad of [{}, { sort_order: -1 }, { sort_order: 1.5 }, { seed_code: 'OTHER' }, { active: 'no' }]) expect(reasonUpdateSchema.safeParse(bad).success).toBe(false);
  });

  it('list queries: filters, limit 1 … 500, dates in order, own cursors only; export names its view', () => {
    expect(adjustmentListQuerySchema.parse({})).toEqual({ limit: 100 });
    expect(adjustmentListQuerySchema.safeParse({ status: 'POSTED', location_id: ID(1), reason_id: ID(2), item_id: ID(3), date_from: '2026-12-01',
      date_to: '2026-12-24', limit: '500' }).success).toBe(true);
    for (const bad of [{ status: 'APPROVED' }, { limit: '501' }, { date_from: '2026-12-02', date_to: '2026-12-01' }, { cursor: 'abc' }, { search: 'x' }]) {
      expect(adjustmentListQuerySchema.safeParse(bad).success).toBe(false);
      expect(adjustmentLineQuerySchema.safeParse(bad).success).toBe(false);
    }
    expect(adjustmentExportQuerySchema.safeParse({ view: 'lines', status: 'PENDING' }).success).toBe(true);
    for (const bad of [{}, { view: 'all' }, { view: 'lines', limit: '5' }]) expect(adjustmentExportQuerySchema.safeParse(bad).success).toBe(false);
  });
});

describe('rules and texts', () => {
  it('counts at once only for an Owner / Manager login holding stock.adjust (D-4)', () => {
    expect(['OWNER', 'MANAGER', 'STORE_KEEPER', 'KITCHEN', 'ACCOUNTANT'].map(isAdjustmentDecider)).toEqual([true, true, false, false, false]);
    expect([countsAtOnce('OWNER', true), countsAtOnce('MANAGER', true), countsAtOnce('MANAGER', false), countsAtOnce('STORE_KEEPER', true)])
      .toEqual([true, true, false, false]);
  });

  it('number ADJ- + at least 6 digits; ledger text = reason, or reason: note (D-8)', () => {
    expect([adjustmentNumber('1'), adjustmentNumber(42), adjustmentNumber('1234567')]).toEqual(['ADJ-000001', 'ADJ-000042', 'ADJ-1234567']);
    expect([ledgerText('Staff ka khana', null), ledgerText('Doosri wajah', 'Chai')]).toEqual(['Staff ka khana', 'Doosri wajah: Chai']);
  });

  it('the database guards become the API errors; an unknown database error is not dressed up', () => {
    const raised = (message: string) => ({ code: 'P0001', message });
    const mapped = (error: unknown) => {
      const result = mapAdjustmentGuard(error);
      return result instanceof AppError ? [result.status, result.code] : null;
    };
    expect(mapped(raised('ADJUSTMENT_ALREADY_DECIDED: this stock adjustment was already approved or rejected'))).toEqual([409, 'ADJUSTMENT_ALREADY_DECIDED']);
    expect(mapped(raised('ADJUSTMENT_DECIDER_NOT_MANAGER: only an Owner or Manager'))).toEqual([403, 'ADJUSTMENT_DECIDER_NOT_MANAGER']);
    expect(mapped(raised('ADJUSTMENT_NOT_YOUR_KITCHEN: a Kitchen login'))).toEqual([404, 'LOCATION_NOT_FOUND']);
    expect(mapped(raised('ADJUSTMENT_NOT_A_STORE: a Store Keeper'))).toEqual([404, 'LOCATION_NOT_FOUND']);
    expect(mapped(raised('ADJUSTMENT_REASON_OWNER_ONLY: only an Owner'))).toEqual([403, 'FORBIDDEN']);
    expect(mapped(raised('ADJUSTMENT_REASON_IN_USE: a reason'))).toEqual([409, 'ADJUSTMENT_REASON_IN_USE']);
    expect(mapped(raised('ITEM_INACTIVE: an item'))).toEqual([409, 'ITEM_INACTIVE']);
    expect(mapped(raised('Stock balance cannot go below zero'))).toEqual([409, 'NEGATIVE_BALANCE']);
    expect(mapped(raised('An adjustment requires an existing opening or receipt entry for the same item and location'))).toEqual([409, 'OPENING_REQUIRED']);
    expect(mapped(raised('ADJUSTMENT_POSTING_OLD_MOVEMENT: a posting names a ledger row written in the same transaction'))).toEqual([409, 'ADJUSTMENT_POSTING_OLD_MOVEMENT']);
    expect(mapped(raised("ADJUSTMENT_POSTING_COUNT_MOVEMENT: a stock count's ledger row"))).toEqual([409, 'ADJUSTMENT_POSTING_COUNT_MOVEMENT']);
    expect(mapped({ code: '23505', constraint: 'stock_adjustment_reason_name_unique' })).toEqual([409, 'ADJUSTMENT_REASON_NAME_TAKEN']);
    expect(mapped({ code: '23514', constraint: 'stock_adjustment_reason_not_count' })).toEqual([400, 'RESERVED_REASON']);
    // ADJUSTMENT_NOT_LINKED, ADJUSTMENT_FIXED and the like are bugs: they stay a 500.
    expect(mapped(raised('ADJUSTMENT_NOT_LINKED: ADJUSTMENT movement x is not the posting'))).toBeNull();
    expect(mapped(raised('ADJUSTMENT_FIXED: the lines of a stock adjustment are written once'))).toBeNull();
    expect(mapped(new Error('connection lost'))).toBeNull();
  });

  it('events: strict facts without value, quantity or note; Open-only notification for holders of stock.adjust; both decision routes are linked', () => {
    const facts = { adjustment_id: ID(1), adjustment_number: 'ADJ-000007', location_name: 'Main Store', line_count: 2, written_by_name: 'Kashif' };
    expect(adjustmentNeededFacts.safeParse(facts).success).toBe(true);
    for (const extra of ['value', 'note', 'quantity', 'item_name']) expect(adjustmentNeededFacts.safeParse({ ...facts, [extra]: 'x' }).success).toBe(false);
    expect(adjustmentNeededFacts.safeParse({ ...facts, adjustment_number: 'A-1' }).success).toBe(false);
    expect(adjustmentResolvedFacts.safeParse({ adjustment_id: ID(1), outcome: 'REJECTED', by_name: null, at: '2026-12-24T10:00:00.000Z' }).success).toBe(true);
    expect(adjustmentResolvedFacts.safeParse({ adjustment_id: ID(1), outcome: 'POSTED', by_name: null, at: '2026-12-24T10:00:00.000Z' }).success).toBe(false);
    const need = definitionOf('stock.adjustment_approval_needed')!;
    if (need.role === 'RESOLVE') throw new Error('expected a NEED definition');
    // Only the logins that can decide are told: Owner / Manager logins holding stock.adjust.
    expect([need.kind, need.requiredPermission, need.kitchenOnly, need.recipientRoles]).toEqual(['ACTION', 'stock.adjust', false, ['OWNER', 'MANAGER']]);
    const rendered = need.render(facts);
    expect(rendered).toMatchObject({ title: 'Stock adjustment to approve: ADJ-000007', body: '2 items at Main Store · by Kashif', actions: [],
      link: `/stock/adjustments?open=${ID(1)}` });
    expect(Object.keys(rendered.payload).sort()).toEqual([...PAYLOAD_ALLOW_LIST['stock.adjustment_approval_needed']!].sort());
    expect(definitionOf('stock.adjustment_approval_resolved')).toMatchObject({ role: 'RESOLVE', resolves: 'stock.adjustment_approval_needed' });
    const linked = NOTIFICATION_ACTION_ROUTES.filter(route => route.entityType === 'STOCK_ADJUSTMENT');
    expect(linked.map(route => [route.url, route.actionOf({}), [...route.alreadyDone]])).toEqual([
      [`${BASE}/:id/approve`, 'APPROVE', ['ADJUSTMENT_ALREADY_DECIDED']], [`${BASE}/:id/reject`, 'REJECT', ['ADJUSTMENT_ALREADY_DECIDED']]]);
  });

  it('permissions (contract 6): the two new codes, their requirements and starting roles', () => {
    const code = (name: string) => PERMISSION_CATALOG.find(d => d.code === name)!;
    expect(code('stock.adjust.request')).toMatchObject({ group: 'Stock', owner_only: false, requires: ['item.view', 'location.view'] });
    expect(code('stock.adjust.reason.manage')).toMatchObject({ group: 'Stock', owner_only: true, requires: ['stock.view'] });
    expect(code('stock.adjust')).toMatchObject({ owner_only: false, requires: ['stock.view'],
      label: 'Stock adjustments (adjust at once and approve: works only for Owner and Manager logins; others write for approval)' });
    expect(OWNER_ONLY_CODES.has('stock.adjust.reason.manage')).toBe(true);
    expect(STORE_KEEPER_ADJUSTMENT_CODES).toEqual(['item.view', 'location.view', 'stock.adjust.request']);
    for (const codes of [KITCHEN_STARTING_CODES, STORE_KEEPER_STARTING_CODES]) {
      expect(codes).toContain('stock.adjust.request');
      expect(codes).not.toContain('stock.adjust');
      expect(codes).not.toContain('stock.view');
    }
  });
});

describe('routes (contract 5, 6) with a repository double', () => {
  const apps: FastifyInstance[] = [];
  afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

  const document: AdjustmentDocument = {
    id: ID(9), number: 'ADJ-000001', status: 'PENDING', location: { id: ID(3), name: 'Main Store' }, created_at: '2026-12-24T10:00:00.000Z',
    business_date: '2026-12-24', created_by: { id: ID(5), name: 'Kashif', role: 'STORE_KEEPER' }, decision: null, can_decide: false,
    lines: [{ line_no: 1, item: { id: ID(1), code: 'ITM-000001', name: 'Rice, "basmati"' }, unit: 'KG', base_unit: 'KG', direction: 'DOWN', quantity: '2',
      quantity_base: '2', reason: { id: ID(2), name: 'Ginti mein kam nikla' }, note: null, value: '100.00', value_estimated: true }],
    total_down: '100.00', total_up: null,
  };
  const lineRow: AdjustmentLineRow = {
    id: ID(8), at: '2026-12-01T10:00:00.000Z', business_date: '2026-12-01', document: null, location: { id: ID(3), name: 'Main Store' },
    item: { id: ID(1), code: 'ITM-000001', name: 'Rice' }, unit: 'KG', base_unit: 'KG', direction: 'UP', quantity: '1', quantity_base: '1', reason: null,
    reason_text: '=SUM(A1)', note: null, value: null, value_estimated: false,
  };
  const summary: AdjustmentSummary = {
    pending_count: 1, period: { date_from: '2026-12-01', date_to: '2026-12-24' }, month: { down: { lines: 2, value: '100.00' }, up: { lines: 0, value: null } },
    by_reason: [{ reason_id: ID(2), name: 'Ginti mein kam nikla', direction: 'DOWN', lines: 2, quantity_by_unit: [{ unit: 'KG', quantity: '3' }, { unit: 'PCS', quantity: '4' }],
      value: '100.00', previous_month_value: null }],
  };

  function setup(auth: AuthContext | null, exact = false) {
    const repository = {
      listReasons: vi.fn<StockAdjustmentRepository['listReasons']>().mockResolvedValue([]),
      createReason: vi.fn<StockAdjustmentRepository['createReason']>().mockResolvedValue({ id: ID(2), name: 'Naya', direction: 'DOWN', note_required: false,
        active: true, sort_order: 100, seeded: false, used_count: 0, can_close: true }),
      updateReason: vi.fn<StockAdjustmentRepository['updateReason']>().mockResolvedValue(null),
      create: vi.fn<StockAdjustmentRepository['create']>().mockResolvedValue({ row: document, replay: false }),
      decide: vi.fn<StockAdjustmentRepository['decide']>().mockResolvedValue({ row: { ...document, status: 'POSTED' }, replay: true }),
      list: vi.fn<StockAdjustmentRepository['list']>().mockResolvedValue({ rows: [document], next_cursor: 'next' }),
      get: vi.fn<StockAdjustmentRepository['get']>().mockResolvedValue(null),
      listLines: vi.fn<StockAdjustmentRepository['listLines']>().mockResolvedValue({ rows: [lineRow], next_cursor: null }),
      summary: vi.fn<StockAdjustmentRepository['summary']>().mockResolvedValue(summary),
    } satisfies StockAdjustmentRepository;
    const unused = { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() };
    const app = buildApp({
      repository: unused as never, uomRepository: unused as never, brandRepository: unused as never, packVariantRepository: unused as never,
      supplierRepository: unused as never, purchaseRecordRepository: unused as never, stockLocationRepository: unused as never,
      stockRepository: unused as never, goodsReceiptRepository: unused as never, purchaseOrderRepository: unused as never,
      stockTransferRepository: unused as never, stockAdjustmentRepository: repository, authProvider: async () => (exact ? auth : withRoleDefaults(auth)),
    });
    apps.push(app);
    return { app, repository };
  }
  const owner: AuthContext = { userId: ID(5), role: 'OWNER', branchId: 'branch-1' };
  const manager: AuthContext = { ...owner, role: 'MANAGER' };
  const keeper: AuthContext = { ...owner, role: 'STORE_KEEPER', permissions: new Set(['item.view', 'location.view', 'stock.adjust.request']) };
  const keyed = { 'idempotency-key': 'k-1' };

  it('create: either code; needs an Idempotency-Key; 201, a replay 200; the access comes from the permissions', async () => {
    const { app, repository } = setup(keeper, true);
    expect((await app.inject({ method: 'POST', url: BASE, payload: body() })).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await app.inject({ method: 'POST', url: BASE, payload: body([]), headers: keyed })).statusCode).toBe(400);
    const created = await app.inject({ method: 'POST', url: BASE, payload: body(), headers: keyed });
    expect([created.statusCode, created.json().number]).toEqual([201, 'ADJ-000001']);
    expect(repository.create).toHaveBeenCalledWith(expect.objectContaining({ location_id: ID(3) }), { key: 'k-1', hash: expect.stringMatching(/^[0-9a-f]{64}$/) },
      expect.objectContaining({ role: 'STORE_KEEPER' }), { canSeeCost: false, canSeeStock: false, holdsAdjust: false });
    repository.create.mockResolvedValueOnce({ row: document, replay: true });
    const replay = await app.inject({ method: 'POST', url: BASE, payload: body(), headers: keyed });
    expect([replay.statusCode, replay.headers['idempotent-replay']]).toEqual([200, 'true']);
    const boss = setup(manager);
    await boss.app.inject({ method: 'POST', url: BASE, payload: body(), headers: keyed });
    expect(boss.repository.create.mock.calls[0]![3]).toEqual({ canSeeCost: true, canSeeStock: true, holdsAdjust: true });
    const nobody = setup({ ...owner, role: 'CASHIER' });
    expect((await nobody.app.inject({ method: 'POST', url: BASE, payload: body(), headers: keyed })).statusCode).toBe(403);
    expect((await setup(null).app.inject({ method: 'GET', url: BASE })).statusCode).toBe(401);
  });

  it('approve / reject: stock.adjust; reject needs its reason; the two bodies hash apart; unknown ids are 404', async () => {
    const { app, repository } = setup(manager);
    const approved = await app.inject({ method: 'POST', url: `${BASE}/${ID(9)}/approve`, payload: {}, headers: keyed });
    expect([approved.statusCode, approved.headers['idempotent-replay'], approved.json().status]).toEqual([200, 'true', 'POSTED']);
    expect(repository.decide.mock.calls[0]!.slice(0, 2)).toEqual([ID(9), { decision: 'APPROVED', reason: null }]);
    expect((await app.inject({ method: 'POST', url: `${BASE}/${ID(9)}/approve`, payload: { reason: 'x' }, headers: keyed })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `${BASE}/${ID(9)}/reject`, payload: {}, headers: keyed })).statusCode).toBe(400);
    await app.inject({ method: 'POST', url: `${BASE}/${ID(9)}/reject`, payload: { reason: 'Ginti dobara karo' }, headers: keyed });
    expect(repository.decide.mock.calls[1]!.slice(0, 2)).toEqual([ID(9), { decision: 'REJECTED', reason: 'Ginti dobara karo' }]);
    expect(repository.decide.mock.calls[0]![2].hash).not.toBe(repository.decide.mock.calls[1]![2].hash);
    expect((await app.inject({ method: 'POST', url: `${BASE}/nope/approve`, payload: {}, headers: keyed })).json().error).toBe('ADJUSTMENT_NOT_FOUND');
    expect((await app.inject({ method: 'POST', url: `${BASE}/${ID(9)}/reject`, payload: { reason: 'theek nahi' } })).json().error).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const writer = setup(keeper, true);
    for (const path of ['approve', 'reject']) {
      const refused = await writer.app.inject({ method: 'POST', url: `${BASE}/${ID(9)}/${path}`, payload: { reason: 'theek nahi' }, headers: keyed });
      expect([refused.statusCode, refused.json().error]).toEqual([403, 'FORBIDDEN']);
    }
    expect(writer.repository.decide).not.toHaveBeenCalled();
  });

  it('reasons setup is for the Owner only (stock.adjust.reason.manage); reading for either code; reserved name 400; unknown reason 404', async () => {
    const boss = setup(owner);
    expect((await boss.app.inject({ method: 'POST', url: `${BASE}/reasons`, payload: { name: 'Naya', direction: 'DOWN' } })).statusCode).toBe(201);
    expect((await boss.app.inject({ method: 'POST', url: `${BASE}/reasons`, payload: { name: 'stock count cnt-9', direction: 'DOWN' } })).json().error).toBe('RESERVED_REASON');
    expect((await boss.app.inject({ method: 'PATCH', url: `${BASE}/reasons/${ID(2)}`, payload: { name: 'Stock count CNT-1' } })).json().error).toBe('RESERVED_REASON');
    expect((await boss.app.inject({ method: 'PATCH', url: `${BASE}/reasons/${ID(2)}`, payload: { active: false } })).json().error).toBe('ADJUSTMENT_REASON_NOT_FOUND');
    expect((await boss.app.inject({ method: 'GET', url: `${BASE}/reasons?include_closed=true` })).statusCode).toBe(200);
    expect(boss.repository.listReasons).toHaveBeenCalledWith(true, expect.anything());
    for (const auth of [manager, keeper]) {
      const { app, repository } = setup(auth, auth === keeper);
      expect((await app.inject({ method: 'POST', url: `${BASE}/reasons`, payload: { name: 'Naya', direction: 'DOWN' } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'PATCH', url: `${BASE}/reasons/${ID(2)}`, payload: { active: false } })).statusCode).toBe(403);
      expect((await app.inject({ method: 'GET', url: `${BASE}/reasons` })).statusCode).toBe(200);
      expect(repository.listReasons).toHaveBeenCalledWith(false, expect.anything());
      expect(repository.createReason).not.toHaveBeenCalled();
    }
  });

  it('lists: a page with X-Next-Cursor; 404 for an unknown document; bad queries 400', async () => {
    const { app, repository } = setup(keeper, true);
    const page = await app.inject({ method: 'GET', url: `${BASE}?status=PENDING&limit=1` });
    expect([page.statusCode, page.headers['x-next-cursor'], page.json().length]).toEqual([200, 'next', 1]);
    expect(repository.list).toHaveBeenCalledWith({ status: 'PENDING', limit: 1 }, expect.anything(), expect.anything());
    expect((await app.inject({ method: 'GET', url: `${BASE}/${ID(9)}` })).json().error).toBe('ADJUSTMENT_NOT_FOUND');
    expect((await app.inject({ method: 'GET', url: `${BASE}/lines?item_id=${ID(1)}` })).json()).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: `${BASE}/summary` })).json().pending_count).toBe(1);
    for (const url of [`${BASE}?status=X`, `${BASE}/lines?limit=0`, `${BASE}/summary?date_from=1`, `${BASE}/export.csv?view=x`]) {
      expect((await app.inject({ method: 'GET', url })).statusCode).toBe(400);
    }
  });

  it('CSV: three views, cells guarded against formulas, Rs columns only with item.cost.view; too many rows 400', async () => {
    const boss = setup(owner);
    const plain = setup(keeper, true);
    for (const each of [boss, plain]) each.repository.list.mockResolvedValue({ rows: [document], next_cursor: null });
    const rowsOf = async (app: FastifyInstance, view: string) => {
      const response = await app.inject({ method: 'GET', url: `${BASE}/export.csv?view=${view}` });
      expect([response.statusCode, response.headers['content-type']]).toEqual([200, 'text/csv; charset=utf-8']);
      return response.body.replace('\ufeff', '').trimEnd().split('\r\n');
    };
    expect(await rowsOf(boss.app, 'documents')).toEqual([
      'number,status,business_date,created_at,location,lines,created_by,created_role,decided_by,decided_at,decision_reason,total_down,total_up,value_estimated',
      'ADJ-000001,PENDING,2026-12-24,2026-12-24 15:00:00,Main Store,1,Kashif,STORE_KEEPER,,,,100.00,,ESTIMATE']);
    expect((await rowsOf(boss.app, 'lines'))[1]).toBe("2026-12-01 15:00:00,2026-12-01,,POSTED,Main Store,ITM-000001,Rice,UP,1,KG,1,KG,'=SUM(A1),,,");
    expect((await rowsOf(boss.app, 'reasons'))[1]).toBe('Ginti mein kam nikla,DOWN,2,3 KG; 4 PCS,100.00,');
    expect(boss.repository.list.mock.calls[0]![0]).toEqual({ limit: 5000 });
    expect((await rowsOf(plain.app, 'documents'))[0]).toBe('number,status,business_date,created_at,location,lines,created_by,created_role,decided_by,decided_at,decision_reason');
    expect((await rowsOf(plain.app, 'lines'))[0]).not.toMatch(/value/);
    expect((await rowsOf(plain.app, 'reasons'))[0]).toBe('reason,direction,lines,quantities');
    // A decided one: both times in Karachi time, the decision after midnight.
    boss.repository.list.mockResolvedValueOnce({ rows: [{ ...document, status: 'REJECTED', decision: { decided_by: { ...document.created_by, name: 'Ahmed' }, decided_at: '2026-12-24T21:26:05.123Z', reason: null } }], next_cursor: null });
    expect((await rowsOf(boss.app, 'documents'))[1]).toContain(',2026-12-24 15:00:00,Main Store,1,Kashif,STORE_KEEPER,Ahmed,2026-12-25 02:26:05,,');
    // More rows than one file holds (the page has a next cursor): narrow the filters.
    boss.repository.list.mockResolvedValue({ rows: [document], next_cursor: 'more' });
    const large = await boss.app.inject({ method: 'GET', url: `${BASE}/export.csv?view=documents&status=PENDING` });
    expect([large.statusCode, large.json().error, large.json().max_rows]).toEqual([400, 'ADJUSTMENT_EXPORT_TOO_LARGE', 5000]);
  });
});
