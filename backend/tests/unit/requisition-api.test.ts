import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import type { ItemRepository } from '../../src/inventory/application/item-repository.js';
import type { UomRepository } from '../../src/inventory/application/uom-repository.js';
import type { BrandRepository } from '../../src/inventory/application/brand-repository.js';
import type { PackVariantRepository } from '../../src/inventory/application/pack-variant-repository.js';
import type { SupplierRepository } from '../../src/inventory/application/supplier-repository.js';
import type { PurchaseRecordRepository } from '../../src/inventory/application/purchase-record-repository.js';
import type { StockLocationRepository } from '../../src/inventory/application/stock-location-repository.js';
import type { StockRepository } from '../../src/inventory/application/stock-repository.js';
import type { GoodsReceiptRepository } from '../../src/inventory/application/goods-receipt-repository.js';
import type { PurchaseOrderRepository } from '../../src/inventory/application/purchase-order-repository.js';
import type { StockTransferRepository } from '../../src/inventory/application/stock-transfer-repository.js';
import type { RequisitionRepository } from '../../src/inventory/application/requisition-repository.js';
import type { Requisition } from '../../src/inventory/domain/requisition.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const reqId = 'b1b1b1b1-1111-4111-8111-111111111111';
const kitchenId = 'a1a1a1a1-1111-4111-8111-111111111111';
const storeId = 'a2a2a2a2-2222-4222-8222-222222222222';
const itemId = 'c3c3c3c3-3333-4333-8333-333333333333';
const itemId2 = 'c3c3c3c3-3333-4333-8333-333333333334';
const lineId = 'f1f1f1f1-1111-4111-8111-111111111111';
const lineId2 = 'f1f1f1f1-1111-4111-8111-111111111112';
const owner = withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: 'branch-1' });
const manager = withRoleDefaults({ userId: 'manager-1', role: 'MANAGER', branchId: 'branch-1' });
const keeper = withRoleDefaults({ userId: 'keeper-1', role: 'STORE_KEEPER', branchId: 'branch-1' });
const kitchen = withRoleDefaults({ userId: 'kitchen-1', role: 'KITCHEN', branchId: 'branch-1', kitchenLocationId: kitchenId });
const saved: Requisition = {
  id: reqId, requisition_number: 'REQ-000001', branch_id: 'branch-1', kitchen_location_id: kitchenId, kitchen_location_name: 'Upper Kitchen',
  needed_by: null, note: null, status: 'OPEN', status_reason: null, created_by: 'kitchen-1', created_by_name: 'Upper Kitchen Login',
  created_at: '2026-12-09T00:00:00.000Z', updated_at: '2026-12-09T00:00:00.000Z', live_version: '3', lines: [], transfers: [],
};

const apps: FastifyInstance[] = [];
const unused = {
  repository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies ItemRepository,
  uomRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() } satisfies UomRepository,
  brandRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() } satisfies BrandRepository,
  packVariantRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() } satisfies PackVariantRepository,
  supplierRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() } satisfies SupplierRepository,
  purchaseRecordRepository: { create: vi.fn(), list: vi.fn(), getRateComparison: vi.fn() } satisfies PurchaseRecordRepository,
  stockLocationRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() } satisfies StockLocationRepository,
  stockRepository: { createOpening: vi.fn(), createAdjustment: vi.fn(), listBalances: vi.fn(), listMovements: vi.fn(), listNegativeBalances: vi.fn() } satisfies StockRepository,
  goodsReceiptRepository: { create: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies GoodsReceiptRepository,
  purchaseOrderRepository: { create: vi.fn(), update: vi.fn(), cancel: vi.fn(), close: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies PurchaseOrderRepository,
  stockTransferRepository: { send: vi.fn(), receive: vi.fn(), cancel: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies StockTransferRepository,
};

/** `auth` is used exactly as given (no role defaults added). */
function setup(auth: AuthContext | null = owner) {
  const requisitions = {
    create: vi.fn<RequisitionRepository['create']>().mockResolvedValue(saved),
    list: vi.fn<RequisitionRepository['list']>().mockResolvedValue({ rows: [], next_cursor: null }),
    get: vi.fn<RequisitionRepository['get']>().mockResolvedValue(saved),
    decide: vi.fn<RequisitionRepository['decide']>().mockResolvedValue(saved),
    send: vi.fn<RequisitionRepository['send']>().mockResolvedValue(null),
    closeLines: vi.fn<RequisitionRepository['closeLines']>().mockResolvedValue(saved),
    cancel: vi.fn<RequisitionRepository['cancel']>().mockResolvedValue({ ...saved, status: 'CANCELLED', status_reason: 'x' }),
  } satisfies RequisitionRepository;
  const app = buildApp({ ...unused, requisitionRepository: requisitions, authProvider: async () => auth });
  apps.push(app);
  return { app, requisitions };
}
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });
const URL = '/api/inventory/requisitions';
const createBody = { lines: [{ item_id: itemId, quantity: '20' }, { item_id: itemId2, quantity: '12.5', note: 'boneless' }] };

describe('ADR-0019 D-03 demand create', () => {
  it('a Kitchen user creates for their own kitchen (no kitchen in the body): 201, passed to the repository', async () => {
    const { app, requisitions } = setup(kitchen);
    const response = await app.inject({ method: 'POST', url: URL, payload: { ...createBody, needed_by: '2026-12-10T06:00:00+05:00', note: 'Dinner rush' } });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual(saved);
    expect(requisitions.create).toHaveBeenCalledWith({ ...createBody, needed_by: '2026-12-10T06:00:00+05:00', note: 'Dinner rush' }, kitchen);
  });

  it.each([
    [{ lines: [] }, 'no lines'],
    [{ lines: [{ item_id: itemId, quantity: '0' }] }, 'zero quantity'],
    [{ lines: [{ item_id: itemId, quantity: 5 }] }, 'number instead of a decimal string'],
    [{ lines: [{ item_id: itemId, quantity: '1' }, { item_id: itemId.toUpperCase(), quantity: '2' }] }, 'same item twice (any case)'],
    [{ lines: [{ item_id: 'not-a-uuid', quantity: '1' }] }, 'bad item id'],
    [{ ...createBody, needed_by: 'tomorrow' }, 'needed_by not an ISO time'],
    [{ ...createBody, note: '   ' }, 'blank note'],
    [{ ...createBody, status: 'SENT' }, 'a status from the client'],
    [{ ...createBody, requisition_number: 'REQ-1' }, 'a number from the client'],
    [{ lines: Array.from({ length: 101 }, (_, i) => ({ item_id: `c3c3c3c3-3333-4333-8333-${String(i).padStart(12, '0')}`, quantity: '1' })) }, 'more than 100 lines'],
  ] as [object, string][])('400 VALIDATION_ERROR for %j (%s)', async (payload, _label) => {
    void _label;
    const { app, requisitions } = setup(kitchen);
    const response = await app.inject({ method: 'POST', url: URL, payload });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('VALIDATION_ERROR');
    expect(requisitions.create).not.toHaveBeenCalled();
  });

  it('needs requisition.create (a Store Keeper with the starting set is refused) and a valid login', async () => {
    const refused = await setup(keeper).app.inject({ method: 'POST', url: URL, payload: createBody });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: 'FORBIDDEN', message: 'This action needs the permission "requisition.create"' });
    expect((await setup(null).app.inject({ method: 'POST', url: URL, payload: createBody })).statusCode).toBe(401);
  });

  it('a repository null answers 404 NOT_FOUND; repository errors pass through unchanged', async () => {
    const { app, requisitions } = setup(manager);
    requisitions.create.mockResolvedValueOnce(null);
    expect((await app.inject({ method: 'POST', url: URL, payload: { ...createBody, kitchen_location_id: kitchenId } })).json().error).toBe('NOT_FOUND');
    requisitions.create.mockRejectedValueOnce(new AppError(403, 'NOT_YOUR_KITCHEN', 'x'));
    const other = await app.inject({ method: 'POST', url: URL, payload: { ...createBody, kitchen_location_id: kitchenId } });
    expect(other.statusCode).toBe(403);
    expect(other.json().error).toBe('NOT_YOUR_KITCHEN');
  });
});

describe('ADR-0019 D-03 demand list, open, decide, send, close, cancel', () => {
  it('list parses the filters (status list, waiting_approval, can_send) and refuses unknown ones', async () => {
    const { app, requisitions } = setup(keeper);
    const ok = await app.inject({ method: 'GET', url: `${URL}?status=OPEN,PARTLY_SENT&can_send=true&kitchen_location_id=${kitchenId}` });
    expect(ok.statusCode).toBe(200);
    expect(requisitions.list).toHaveBeenCalledWith({ status: ['OPEN', 'PARTLY_SENT'], can_send: true, kitchen_location_id: kitchenId }, keeper);
    for (const query of ['status=DONE', 'waiting_approval=yes', 'page=2']) {
      expect((await app.inject({ method: 'GET', url: `${URL}?${query}` })).statusCode).toBe(400);
    }
  });

  it('get: 404 REQUISITION_NOT_FOUND for another branch / kitchen; 400 for a malformed id', async () => {
    const { app, requisitions } = setup(kitchen);
    requisitions.get.mockResolvedValueOnce(null);
    const missing = await app.inject({ method: 'GET', url: `${URL}/${reqId}` });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ error: 'REQUISITION_NOT_FOUND', message: 'Demand not found' });
    expect((await app.inject({ method: 'GET', url: `${URL}/nope` })).statusCode).toBe(400);
  });

  it('decide needs requisition.approve; a Kitchen user and a Store Keeper are refused', async () => {
    const payload = { lines: [{ line_id: lineId, decision: 'APPROVE' }, { line_id: lineId2, decision: 'REJECT', reason: 'Too much' }] };
    for (const auth of [kitchen, keeper]) {
      const response = await setup(auth).app.inject({ method: 'POST', url: `${URL}/${reqId}/decisions`, payload });
      expect(response.statusCode).toBe(403);
    }
    const { app, requisitions } = setup(manager);
    expect((await app.inject({ method: 'POST', url: `${URL}/${reqId}/decisions`, payload })).statusCode).toBe(200);
    expect(requisitions.decide).toHaveBeenCalledWith(reqId, payload, manager, undefined);
  });

  it.each([
    [{ lines: [{ line_id: lineId, decision: 'MAYBE' }] }],
    [{ lines: [{ line_id: lineId, decision: 'REJECT', approved_quantity: '1', reason: 'x' }] }],
    [{ lines: [{ line_id: lineId, decision: 'APPROVE' }, { line_id: lineId, decision: 'REJECT', reason: 'x' }] }],
    [{ lines: [{ line_id: lineId, decision: 'APPROVE', approved_quantity: '-1' }] }],
    [{ lines: [] }],
  ])('decide 400 VALIDATION_ERROR for %j', async (payload) => {
    const { app, requisitions } = setup(manager);
    expect((await app.inject({ method: 'POST', url: `${URL}/${reqId}/decisions`, payload })).statusCode).toBe(400);
    expect(requisitions.decide).not.toHaveBeenCalled();
  });

  it('send needs requisition.fulfil (Store Keeper yes, Kitchen no); 201 { requisition, transfer }', async () => {
    const payload = { from_location_id: storeId, confirmNegative: true, lines: [{ line_id: lineId, quantity: '5' }] };
    expect((await setup(kitchen).app.inject({ method: 'POST', url: `${URL}/${reqId}/send`, payload })).statusCode).toBe(403);
    const { app, requisitions } = setup(keeper);
    requisitions.send.mockResolvedValueOnce({ requisition: saved, transfer: { id: 'x' } as never });
    const sent = await app.inject({ method: 'POST', url: `${URL}/${reqId}/send`, payload });
    expect(sent.statusCode).toBe(201);
    expect(sent.json()).toEqual({ requisition: saved, transfer: { id: 'x' } });
    expect(requisitions.send).toHaveBeenCalledWith(reqId, payload, keeper);
    for (const bad of [{ ...payload, lines: [{ line_id: lineId, quantity: '0' }] }, { ...payload, lines: [] }, { lines: payload.lines },
      { ...payload, lines: [{ line_id: lineId, quantity: '1' }, { line_id: lineId, quantity: '2' }] }]) {
      expect((await app.inject({ method: 'POST', url: `${URL}/${reqId}/send`, payload: bad })).statusCode).toBe(400);
    }
    expect((await app.inject({ method: 'POST', url: `${URL}/${reqId}/send`, payload })).json().error).toBe('REQUISITION_NOT_FOUND');
  });

  it('close-lines needs requisition.fulfil and a reason per line', async () => {
    expect((await setup(kitchen).app.inject({ method: 'POST', url: `${URL}/${reqId}/close-lines`, payload: { lines: [{ line_id: lineId, reason: 'x' }] } })).statusCode).toBe(403);
    const { app, requisitions } = setup(keeper);
    expect((await app.inject({ method: 'POST', url: `${URL}/${reqId}/close-lines`, payload: { lines: [{ line_id: lineId }] } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: `${URL}/${reqId}/close-lines`, payload: { lines: [{ line_id: lineId, reason: ' Not in stock ' }] } })).statusCode).toBe(200);
    expect(requisitions.closeLines).toHaveBeenCalledWith(reqId, { lines: [{ line_id: lineId, reason: 'Not in stock' }] }, keeper);
  });

  it('cancel: requisition.cancel cancels any demand; requisition.create only (creator check in the repository); neither = 403', async () => {
    let ctx = setup(manager);
    expect((await ctx.app.inject({ method: 'POST', url: `${URL}/${reqId}/cancel`, payload: { reason: 'Menu changed' } })).statusCode).toBe(200);
    expect(ctx.requisitions.cancel).toHaveBeenCalledWith(reqId, 'Menu changed', manager, true);
    ctx = setup(kitchen);
    expect((await ctx.app.inject({ method: 'POST', url: `${URL}/${reqId}/cancel`, payload: { reason: 'Wrong item' } })).statusCode).toBe(200);
    expect(ctx.requisitions.cancel).toHaveBeenCalledWith(reqId, 'Wrong item', kitchen, false);
    ctx = setup(keeper);
    const refused = await ctx.app.inject({ method: 'POST', url: `${URL}/${reqId}/cancel`, payload: { reason: 'x' } });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().error).toBe('FORBIDDEN');
    expect(ctx.requisitions.cancel).not.toHaveBeenCalled();
    ctx = setup(kitchen);
    expect((await ctx.app.inject({ method: 'POST', url: `${URL}/${reqId}/cancel`, payload: {} })).statusCode).toBe(400);
  });

  it('fails closed: a context without a permission set is refused everywhere, even an Owner', async () => {
    const { app, requisitions } = setup({ userId: 'o', role: 'OWNER', branchId: 'branch-1' });
    for (const [method, url] of [['GET', URL], ['GET', `${URL}/${reqId}`], ['POST', URL], ['POST', `${URL}/${reqId}/decisions`],
      ['POST', `${URL}/${reqId}/send`], ['POST', `${URL}/${reqId}/close-lines`], ['POST', `${URL}/${reqId}/cancel`]] as const) {
      const response = await app.inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
      expect({ url, status: response.statusCode }).toEqual({ url, status: 403 });
    }
    expect(Object.values(requisitions).every(fn => fn.mock.calls.length === 0)).toBe(true);
  });
});
