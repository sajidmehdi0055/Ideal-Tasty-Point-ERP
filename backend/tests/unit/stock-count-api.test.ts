import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import { closeUnderRequirements, GRANTABLE_CODES, STORE_KEEPER_COUNT_CODES } from '../../src/identity/domain/permissions.js';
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
import type { StockCountRepository } from '../../src/inventory/application/stock-count-repository.js';
import type { StockCountRecord } from '../../src/inventory/domain/stock-count.js';
import {
  COUNTER_HEADER_KEYS, COUNTER_LINE_KEYS, FINALISER_LINE_KEYS, HIDDEN_FROM_COUNTER, serializeStockCount,
} from '../../src/inventory/domain/stock-count-view.js';

const COUNT_ID = 'a1a1a1a1-1111-4111-8111-111111111111';
const LINE_ID = 'b2b2b2b2-2222-4222-8222-222222222222';
const ITEM_ID = 'c3c3c3c3-3333-4333-8333-333333333333';
const LOCATION_ID = 'd4d4d4d4-4444-4444-8444-444444444444';

const manager: AuthContext = { userId: 'manager-1', role: 'MANAGER', branchId: 'branch-1', permissions: new Set(closeUnderRequirements(GRANTABLE_CODES)) };
const keeper: AuthContext = { userId: 'keeper-1', role: 'STORE_KEEPER', branchId: 'branch-1', permissions: new Set(STORE_KEEPER_COUNT_CODES) };
const viewer: AuthContext = { userId: 'viewer-1', role: 'STORE_KEEPER', branchId: 'branch-1', permissions: new Set(['item.view', 'location.view', 'count.view']) };
const nobody: AuthContext = { userId: 'nobody-1', role: 'STORE_KEEPER', branchId: 'branch-1', permissions: new Set() };

const record: StockCountRecord = {
  id: COUNT_ID, count_number: 'CNT-000007', branch_id: 'branch-1', location_id: LOCATION_ID, location_name: 'Main Store',
  scope: 'ALL', status: 'SUBMITTED', round: 2, count_type: 'DAILY', business_date: '2026-12-10', status_reason: null, recount_reason: 'Count rice again', note: null,
  started_by: 'keeper-1', started_by_name: 'Asad', submitted_by: 'keeper-1', submitted_by_name: 'Asad', submitted_at: '2026-12-10T05:20:00.000Z',
  finalised_by: null, finalised_by_name: null, finalised_at: null, created_at: '2026-12-10T05:00:00.000Z', updated_at: '2026-12-10T05:20:00.000Z', live_version: '4',
  lines: [{
    id: LINE_ID, line_no: 1, item_id: ITEM_ID, item_code: 'ITM-000021', item_name: 'Rice Sella', base_uom: 'kg',
    counted_quantity: '48.000000', counted_at: '2026-12-10T05:12:40.000Z', counted_by: 'keeper-1', counted_by_name: 'Asad', note: null,
    recount_round: 2, book_at_count: '50.000000', book_now: '40.000000', moved_since_count: '-10.000000', movements_since_count: 1,
    difference_quantity: '-2.000000', balance_after_finalise: '38.000000', adjustment_blocked: false, incoming_transfers_pending: 0, result: null,
    reason: { id: 'e5e5e5e5-5555-4555-8555-555555555555', name: 'Ginti ki ghalti', note: null }, unit_cost: '50.000000', difference_value: '-100.00',
    value_estimated: true, adjusted_since_count: false,
  }],
};

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

function setup(auth: AuthContext | null) {
  const counts = {
    start: vi.fn<StockCountRepository['start']>().mockResolvedValue(record),
    list: vi.fn<StockCountRepository['list']>().mockResolvedValue([]),
    get: vi.fn<StockCountRepository['get']>().mockResolvedValue(record),
    addLines: vi.fn<StockCountRepository['addLines']>().mockResolvedValue(record),
    saveEntries: vi.fn<StockCountRepository['saveEntries']>().mockResolvedValue(record),
    submit: vi.fn<StockCountRepository['submit']>().mockResolvedValue(record),
    sendBack: vi.fn<StockCountRepository['sendBack']>().mockResolvedValue(record),
    finalise: vi.fn<StockCountRepository['finalise']>().mockResolvedValue(record),
    cancel: vi.fn<StockCountRepository['cancel']>().mockResolvedValue(record),
    movementsSince: vi.fn<StockCountRepository['movementsSince']>().mockResolvedValue([]),
    pendingTransfersIn: vi.fn<StockCountRepository['pendingTransfersIn']>().mockResolvedValue([]),
    setReasons: vi.fn<StockCountRepository['setReasons']>().mockResolvedValue(record),
    listReasons: vi.fn<StockCountRepository['listReasons']>().mockResolvedValue([]),
    createReason: vi.fn<StockCountRepository['createReason']>(),
    updateReason: vi.fn<StockCountRepository['updateReason']>(),
    dailyList: vi.fn<StockCountRepository['dailyList']>().mockResolvedValue([]),
    updateDailyList: vi.fn<StockCountRepository['updateDailyList']>().mockResolvedValue([]),
    closingDay: vi.fn<StockCountRepository['closingDay']>(),
  } satisfies StockCountRepository;
  const stock = {
    createOpening: vi.fn(), listBalances: vi.fn(), listMovements: vi.fn(), listNegativeBalances: vi.fn(),
    createAdjustment: vi.fn<StockRepository['createAdjustment']>().mockResolvedValue(null),
  } satisfies StockRepository;
  const app = buildApp({
    repository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies ItemRepository,
    uomRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() } satisfies UomRepository,
    brandRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() } satisfies BrandRepository,
    packVariantRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() } satisfies PackVariantRepository,
    supplierRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() } satisfies SupplierRepository,
    purchaseRecordRepository: { create: vi.fn(), list: vi.fn(), getRateComparison: vi.fn() } satisfies PurchaseRecordRepository,
    stockLocationRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() } satisfies StockLocationRepository,
    stockRepository: stock,
    goodsReceiptRepository: { create: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies GoodsReceiptRepository,
    purchaseOrderRepository: { create: vi.fn(), update: vi.fn(), cancel: vi.fn(), close: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies PurchaseOrderRepository,
    stockTransferRepository: { send: vi.fn(), receive: vi.fn(), cancel: vi.fn(), list: vi.fn(), get: vi.fn() } satisfies StockTransferRepository,
    stockCountRepository: counts,
    authProvider: async () => auth,
  });
  apps.push(app);
  return { app, counts, stock };
}

const base = `/api/inventory/counts/${COUNT_ID}`;

describe('blind count serializer (OQ-6, design 5.6)', () => {
  it('a counter view has exactly the allowed keys, in every status', () => {
    for (const status of ['COUNTING', 'SUBMITTED', 'FINALISED', 'CANCELLED'] as const) {
      const view = serializeStockCount({ ...record, status }, false);
      expect(Object.keys(view).sort()).toEqual([...COUNTER_HEADER_KEYS].sort());
      expect(Object.keys(view.lines[0]!).sort()).toEqual([...COUNTER_LINE_KEYS].sort());
      expect(JSON.stringify(view)).not.toMatch(new RegExp(`"(${HIDDEN_FROM_COUNTER.join('|')})"`));
    }
  });

  it('a finaliser view adds the book figures; to_recount marks the current round only while COUNTING', () => {
    const view = serializeStockCount(record, true);
    expect(Object.keys(view.lines[0]!).sort()).toEqual([...FINALISER_LINE_KEYS].sort());
    expect(view.lines[0]).toMatchObject({ book_at_count: '50.000000', difference_quantity: '-2.000000', to_recount: false });
    expect(serializeStockCount({ ...record, status: 'COUNTING' }, false).lines[0]!.to_recount).toBe(true);
    expect(serializeStockCount({ ...record, status: 'COUNTING', round: 3 }, false).lines[0]!.to_recount).toBe(false);
  });

  it('a new repository field is never sent (allow-list, not deny-list)', () => {
    const withExtra = { ...record, secret: 'x', lines: [{ ...record.lines[0]!, ledger_seq_at_count: '17', book_at_finalise: '1' }] } as unknown as StockCountRecord;
    const json = JSON.stringify(serializeStockCount(withExtra, true));
    expect(json).not.toContain('secret');
    expect(json).not.toContain('ledger_seq_at_count');
  });
});

describe('stock count routes: permissions and scope', () => {
  const routes: { method: 'GET' | 'POST' | 'PUT'; url: string; code: string; payload?: object }[] = [
    { method: 'GET', url: '/api/inventory/counts', code: 'count.view' },
    { method: 'GET', url: base, code: 'count.view' },
    { method: 'POST', url: '/api/inventory/counts', code: 'count.enter', payload: { location_id: LOCATION_ID } },
    { method: 'GET', url: `/api/inventory/counts/pending-transfers?location_id=${LOCATION_ID}`, code: 'count.enter' },
    { method: 'POST', url: `${base}/lines`, code: 'count.enter', payload: { item_ids: [ITEM_ID] } },
    { method: 'PUT', url: `${base}/entries`, code: 'count.enter', payload: { entries: [{ line_id: LINE_ID, counted_quantity: '1' }] } },
    { method: 'POST', url: `${base}/submit`, code: 'count.enter', payload: {} },
    { method: 'GET', url: `${base}/lines/${LINE_ID}/movements`, code: 'count.finalise' },
    { method: 'POST', url: `${base}/send-back`, code: 'count.finalise', payload: { reason: 'x', line_ids: [LINE_ID] } },
    { method: 'POST', url: `${base}/finalise`, code: 'count.finalise', payload: { round: 2 } },
    { method: 'POST', url: `${base}/cancel`, code: 'count.finalise', payload: { reason: 'x' } },
  ];

  it.each([['manager', manager], ['keeper', keeper], ['viewer', viewer], ['nobody', nobody]] as const)('%s: allowed exactly where the code is held', async (_name, auth) => {
    const { app } = setup(auth);
    for (const route of routes) {
      const response = await app.inject({ method: route.method, url: route.url, ...(route.payload ? { payload: route.payload } : {}) });
      const allowed = auth.permissions!.has(route.code);
      expect({ route: `${route.method} ${route.url}`, status: allowed ? 'ok' : response.statusCode })
        .toEqual({ route: `${route.method} ${route.url}`, status: allowed ? 'ok' : 403 });
      if (allowed) expect(response.statusCode).toBeLessThan(300);
    }
  });

  it('401 without a context', async () => {
    const { app } = setup(null);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/counts' })).statusCode).toBe(401);
  });

  it('every count response to a counter is the counter view; to a finaliser the full view', async () => {
    const counter = setup(keeper);
    for (const response of [
      await counter.app.inject({ method: 'GET', url: base }),
      await counter.app.inject({ method: 'POST', url: '/api/inventory/counts', payload: { location_id: LOCATION_ID } }),
      await counter.app.inject({ method: 'POST', url: `${base}/lines`, payload: { item_ids: [ITEM_ID] } }),
      await counter.app.inject({ method: 'PUT', url: `${base}/entries`, payload: { entries: [{ line_id: LINE_ID, counted_quantity: '1' }] } }),
      await counter.app.inject({ method: 'POST', url: `${base}/submit`, payload: {} }),
    ]) {
      expect(response.statusCode).toBeLessThan(300);
      expect(JSON.stringify(response.json())).not.toMatch(new RegExp(`"(${HIDDEN_FROM_COUNTER.join('|')})"`));
    }
    const finaliser = setup(manager);
    expect((await finaliser.app.inject({ method: 'GET', url: base })).json().lines[0].book_at_count).toBe('50.000000');
  });

  it('a count that is not found (another branch / kitchen) answers 404 COUNT_NOT_FOUND', async () => {
    const { app, counts } = setup(manager);
    counts.get.mockResolvedValue(null);
    counts.finalise.mockResolvedValue(null);
    counts.movementsSince.mockResolvedValue(null);
    for (const [method, url, payload] of [['GET', base, undefined], ['POST', `${base}/finalise`, { round: 1 }],
      ['GET', `${base}/lines/${LINE_ID}/movements`, undefined]] as const) {
      const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
      expect(response.statusCode).toBe(404);
      expect(response.json().error).toBe('COUNT_NOT_FOUND');
    }
    counts.start.mockResolvedValue(null);
    const started = await app.inject({ method: 'POST', url: '/api/inventory/counts', payload: { location_id: LOCATION_ID } });
    expect(started.json()).toMatchObject({ error: 'NOT_FOUND' });
  });
});

describe('stock count routes: input', () => {
  it('start: without item_ids = ALL, with = SELECTED (lower-cased ids); duplicates and bad ids refused', async () => {
    const { app, counts } = setup(keeper);
    await app.inject({ method: 'POST', url: '/api/inventory/counts', payload: { location_id: LOCATION_ID.toUpperCase(), item_ids: [ITEM_ID.toUpperCase()], note: '  Month end ' } });
    expect(counts.start).toHaveBeenCalledWith({ location_id: LOCATION_ID, item_ids: [ITEM_ID], note: 'Month end', count_type: 'SURPRISE' }, keeper);
    for (const payload of [{ location_id: LOCATION_ID, item_ids: [ITEM_ID, ITEM_ID] }, { location_id: LOCATION_ID, item_ids: [] },
      { location_id: 'nope' }, { location_id: LOCATION_ID, scope: 'ALL' }]) {
      const response = await app.inject({ method: 'POST', url: '/api/inventory/counts', payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('VALIDATION_ERROR');
    }
  });

  it('entries: decimal strings >= 0 or null; book fields cannot be sent; each line once', async () => {
    const { app, counts } = setup(keeper);
    const ok = await app.inject({ method: 'PUT', url: `${base}/entries`, payload: { entries: [
      { line_id: LINE_ID, counted_quantity: '0' }, { line_id: ITEM_ID, counted_quantity: null, note: null }] } });
    expect(ok.statusCode).toBe(200);
    expect(counts.saveEntries).toHaveBeenCalledWith(COUNT_ID, { entries: [
      { line_id: LINE_ID, counted_quantity: '0' }, { line_id: ITEM_ID, counted_quantity: null, note: null }] }, keeper);
    for (const entry of [{ line_id: LINE_ID, counted_quantity: '-1' }, { line_id: LINE_ID, counted_quantity: 5 },
      { line_id: LINE_ID, counted_quantity: '1e3' }, { line_id: LINE_ID, counted_quantity: '1', book_at_count: '1' }]) {
      expect((await app.inject({ method: 'PUT', url: `${base}/entries`, payload: { entries: [entry] } })).statusCode).toBe(400);
    }
    const twice = await app.inject({ method: 'PUT', url: `${base}/entries`, payload: { entries: [
      { line_id: LINE_ID, counted_quantity: '1' }, { line_id: LINE_ID, counted_quantity: '2' }] } });
    expect(twice.statusCode).toBe(400);
  });

  it('send-back needs at least one chosen line: 400 RECOUNT_LINES_REQUIRED (nothing pre-selected)', async () => {
    const { app, counts } = setup(manager);
    for (const payload of [{ reason: 'Again' }, { reason: 'Again', line_ids: [] }]) {
      const response = await app.inject({ method: 'POST', url: `${base}/send-back`, payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('RECOUNT_LINES_REQUIRED');
    }
    expect(counts.sendBack).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'POST', url: `${base}/send-back`, payload: { line_ids: [LINE_ID] } })).json().error).toBe('VALIDATION_ERROR');
    await app.inject({ method: 'POST', url: `${base}/send-back`, payload: { reason: ' Again ', line_ids: [LINE_ID, LINE_ID] } });
    expect(counts.sendBack).toHaveBeenCalledWith(COUNT_ID, { reason: 'Again', line_ids: [LINE_ID] }, manager);
  });

  it('finalise carries the reviewed round (integer); repository errors pass through unchanged', async () => {
    const { app, counts } = setup(manager);
    for (const payload of [{}, { round: '2' }, { round: 0 }, { round: 1.5 }]) {
      expect((await app.inject({ method: 'POST', url: `${base}/finalise`, payload })).statusCode).toBe(400);
    }
    counts.finalise.mockRejectedValue(new AppError(409, 'COUNT_ADJUSTMENT_NEGATIVE', 'below zero', { lines: [{ line_id: LINE_ID }] }));
    const refused = await app.inject({ method: 'POST', url: `${base}/finalise`, payload: { round: 2 } });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: 'COUNT_ADJUSTMENT_NEGATIVE', message: 'below zero', lines: [{ line_id: LINE_ID }] });
  });

  it('pending-transfers needs a location id; it is matched before /counts/:id', async () => {
    const { app, counts } = setup(keeper);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/counts/pending-transfers' })).statusCode).toBe(400);
    counts.pendingTransfersIn.mockResolvedValue(null);
    expect((await app.inject({ method: 'GET', url: `/api/inventory/counts/pending-transfers?location_id=${LOCATION_ID}` })).statusCode).toBe(404);
    expect(counts.get).not.toHaveBeenCalled();
  });
});

describe('manual adjustments: reserved count reason (design 1.5 item 6)', () => {
  it.each(['Stock count CNT-000001', '  stock count cnt-12', 'STOCK COUNT CNT-'])('refuses "%s" with 400 RESERVED_REASON before any database work', async reason => {
    const { app, stock } = setup(manager);
    const response = await app.inject({ method: 'POST', url: '/api/inventory/stock/adjustments',
      payload: { item_id: ITEM_ID, location_id: LOCATION_ID, quantity_delta: '1', reason } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('RESERVED_REASON');
    expect(stock.createAdjustment).not.toHaveBeenCalled();
  });

  it('other reasons mentioning a count are fine', async () => {
    const { app, stock } = setup(manager);
    await app.inject({ method: 'POST', url: '/api/inventory/stock/adjustments',
      payload: { item_id: ITEM_ID, location_id: LOCATION_ID, quantity_delta: '1', reason: 'Recount after Stock count CNT-000001' } });
    expect(stock.createAdjustment).toHaveBeenCalled();
  });
});
