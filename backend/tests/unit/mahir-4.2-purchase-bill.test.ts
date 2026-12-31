import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { billFilesRuntimeOf, buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import type { GoodsReceiptRepository } from '../../src/inventory/application/goods-receipt-repository.js';
import type { PurchaseBillRepository } from '../../src/inventory/application/purchase-bill-repository.js';
import type { GoodsReceiptView } from '../../src/inventory/domain/goods-receipt.js';
import { goodsReceiptInputSchema } from '../../src/inventory/domain/goods-receipt.js';
import {
  billInputSchema, checkBillInput, formatGrNumber, loadBillFilesConfig, purchaseBillListQuerySchema,
} from '../../src/inventory/domain/purchase-bill.js';
import { grNumberOf } from '../../src/inventory/persistence/purchase-bill.js';
import { FileConfigError, FileStorage } from '../../src/platform/files/file-storage.js';
import { isPdf, startsLikePdf } from '../../src/platform/files/pdf-check.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/**
 * Mahir parity slice 4.2 (docs/engineering/mahir-4.2-purchase-bill-contract.md 5, 9 "API"), without a database: the
 * bill block schema and its early checks, the D-8 permission split and key stripping, the bills list query, the
 * file routes' 503 / 429 / parser plugin, the health state, the BILL_FILES_* settings, the folder checks and the
 * PDF container check.
 */
const ids = { supplier: '44444444-4444-4444-8444-444444444444', location: 'a1a1a1a1-1111-4111-8111-111111111111',
  item: '11111111-1111-4111-8111-111111111111', brand: '22222222-2222-4222-8222-222222222222', pack: '33333333-3333-4333-8333-333333333333' };
const line = { item_id: ids.item, brand_id: ids.brand, pack_variant_id: ids.pack, pack_quantity: '2', rate: '100' };
const receiptBody = (bill?: unknown) => ({ supplier_id: ids.supplier, location_id: ids.location, receipt_date: '2026-12-01', lines: [line], ...(bill ? { bill } : {}) });
const zero = { discount_type: 'AMOUNT', discount_value: '0', tax_amount: '0', other_charges: '0', amount_paid: '0' };
const cash = (amount: string) => ({ amount, method: 'CASH', cash_from: 'COUNTER' });
const BILL_ID = '55555555-5555-4555-8555-555555555555';

const saved: GoodsReceiptView = {
  id: 'f1f1f1f1-1111-4111-8111-111111111111', supplier_id: ids.supplier, location_id: ids.location, receipt_date: '2026-12-01', supplier_bill_no: null,
  purchase_order_id: null, supplier_name: 'Metro', location_name: 'Store', po_number: null, created_at: '2026-12-01T00:00:00Z',
  lines: [{ id: 'l1', line_no: 1, ...line, pack_quantity: '2.000000', rate: '100.000000', conversion_factor: '1.000000', base_quantity: '2.000000',
    purchase_record_id: 'p1', stock_movement_id: 'm1', purchase_order_line_id: null, item_code: 'ITM-1', item_name: 'Oil', base_uom: 'KG', brand_name: 'X',
    pack_uom_name: 'TIN', amount: '200.000000', returned_pack_quantity: '0.000000', cost: { unit_rate: '100.000000', avg_before: null, avg_after: '100.000000' },
    bill_shares: { discount_share: '0.00', tax_share: '0.00', charges_share: '0.00', landed_amount: '200.000000' } }],
  bill: { id: BILL_ID, gr_number: 'GR-000001', items_amount: '200.000000', discount_type: 'AMOUNT', discount_value: '0.00', discount_amount: '0.00',
    tax_amount: '0.00', other_charges: '0.00', bill_total: '200.00', amount_paid: '0.00', payments: [], payment_status: 'UNPAID', balance: '200.00',
    returned_value: '0.00', net_balance: '200.00', cheque_state: null, files: [] },
};

const unused = {
  repository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() },
  uomRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
  brandRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
  packVariantRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
  supplierRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
  purchaseRecordRepository: { create: vi.fn(), list: vi.fn(), getRateComparison: vi.fn() },
  stockLocationRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
  stockRepository: { createOpening: vi.fn(), createAdjustment: vi.fn(), listBalances: vi.fn(), listMovements: vi.fn(), listNegativeBalances: vi.fn() },
  purchaseOrderRepository: { create: vi.fn(), update: vi.fn(), cancel: vi.fn(), close: vi.fn(), list: vi.fn(), get: vi.fn() },
  stockTransferRepository: { send: vi.fn(), receive: vi.fn(), cancel: vi.fn(), list: vi.fn(), get: vi.fn() },
};
const owner: AuthContext = withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: 'branch-1' });
const keeper = (codes: string[]): AuthContext => ({ userId: 'keeper-1', role: 'STORE_KEEPER', branchId: 'branch-1', permissions: new Set(codes) });
const KEEPER_CODES = ['receipt.create', 'receipt.view', 'po.view', 'supplier.view', 'item.view', 'location.view', 'pack_variant.view'];

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

function setup(auth: AuthContext, billFiles?: Parameters<typeof buildApp>[0]['billFiles'], health = false) {
  const receipts = {
    create: vi.fn<GoodsReceiptRepository['create']>().mockResolvedValue(saved),
    list: vi.fn<GoodsReceiptRepository['list']>().mockResolvedValue({ rows: [{
      id: saved.id, supplier_id: ids.supplier, supplier_name: 'Metro', location_id: ids.location, location_name: 'Store', receipt_date: '2026-12-01',
      supplier_bill_no: null, purchase_order_id: null, po_number: null, line_count: 1, created_at: saved.created_at, gr_number: 'GR-000001',
      bill_total: '200.00', payment_status: 'UNPAID' }], next_cursor: null }),
    get: vi.fn<GoodsReceiptRepository['get']>().mockResolvedValue(saved),
  } satisfies GoodsReceiptRepository;
  const bills = {
    list: vi.fn<PurchaseBillRepository['list']>().mockResolvedValue({ rows: [], next_cursor: null }),
    summary: vi.fn<PurchaseBillRepository['summary']>().mockResolvedValue({ month_total: '0.00', we_owe: '0.00', without_files: 0 }),
    paymentAccounts: vi.fn<PurchaseBillRepository['paymentAccounts']>().mockResolvedValue([]),
    addFile: vi.fn<PurchaseBillRepository['addFile']>().mockResolvedValue(null),
    file: vi.fn<PurchaseBillRepository['file']>().mockResolvedValue(null),
  } satisfies PurchaseBillRepository;
  const pool = { query: vi.fn().mockResolvedValue({ rows: [] }) } as unknown as Pool;
  const app = buildApp({
    ...unused, goodsReceiptRepository: receipts, purchaseBillRepository: bills,
    ...(billFiles ? { billFiles } : {}), ...(health ? { health: { pool } } : {}), authProvider: async () => auth,
  });
  apps.push(app);
  return { app, receipts, bills };
}

describe('bill block (5.1): strict, decimal strings, early checks', () => {
  it('accepts rupees with up to 2 decimals, refuses numbers, 3 decimals, 1e12 and unknown keys', () => {
    expect(billInputSchema.parse({ ...zero, discount_value: '10.5', amount_paid: '5', payments: [cash('5')] })).toMatchObject({ discount_value: '10.5' });
    for (const bad of [{ ...zero, tax_amount: 5 }, { ...zero, tax_amount: '1.234' }, { ...zero, tax_amount: '1000000000000' }, { ...zero, tax_amount: '-1' },
      { ...zero, note: 'x' }, { ...zero, payment_method: 'CASH' }, { discount_type: 'AMOUNT' }]) {
      expect(billInputSchema.safeParse(bad).success).toBe(false);
    }
    expect(goodsReceiptInputSchema.parse(receiptBody(zero)).bill).toEqual(zero);
  });

  it('percent over 100, money without a part, a part without money, the fault of one part: 400 INVALID_BILL with the reason', () => {
    const reason = (bill: unknown) => {
      try {
        checkBillInput(billInputSchema.parse(bill));
        return null;
      } catch (error) {
        return (error as { code: string; details: { reason: string } }).details.reason;
      }
    };
    expect(reason({ ...zero, discount_type: 'PERCENT', discount_value: '100.01' })).toBe('PERCENT_OVER_100');
    expect(reason({ ...zero, discount_type: 'PERCENT', discount_value: '100' })).toBeNull();
    expect(reason({ ...zero, amount_paid: '0.01' })).toBe('PARTS_NOT_EQUAL');
    expect(reason({ ...zero, amount_paid: '0.00', payments: [cash('5')] })).toBe('PARTS_NOT_EQUAL');
    expect(reason({ ...zero, amount_paid: '10', payments: [cash('6'), { amount: '4', method: 'BANK', account_id: BILL_ID }] })).toBe('REFERENCE_REQUIRED');
    expect(reason({ ...zero, amount_paid: '10', payments: [cash('10')] })).toBeNull();
    expect(reason({ ...zero, payments: [] })).toBeNull();
  });

  it('GR numbers: shown GR-000123; searched as GR-123, gr000123 or 123', () => {
    expect(formatGrNumber('123')).toBe('GR-000123');
    expect(formatGrNumber(1234567)).toBe('GR-1234567');
    expect(['GR-000123', 'gr123', '000123', '123'].map(grNumberOf)).toEqual(['123', '123', '123', '123']);
    expect(grNumberOf('Metro')).toBeNull();
    expect(grNumberOf('GR-')).toBeNull();
  });

  it('list query: status values, dates in order, strict', () => {
    expect(purchaseBillListQuerySchema.parse({ status: 'OPEN', has_files: 'false', summary: 'true' })).toEqual({ status: 'OPEN', has_files: false, summary: true });
    expect(purchaseBillListQuerySchema.safeParse({ status: 'DUE' }).success).toBe(false);
    expect(purchaseBillListQuerySchema.safeParse({ date_from: '2026-12-02', date_to: '2026-12-01' }).success).toBe(false);
    expect(purchaseBillListQuerySchema.safeParse({ other: '1' }).success).toBe(false);
  });
});

describe('permissions (D-8) over the receipt routes', () => {
  it('receipt.create without purchase.view: saved with no bill block; a bill block is 403; the answer has no bill keys', async () => {
    const { app, receipts } = setup(keeper(KEEPER_CODES));
    const created = await app.inject({ method: 'POST', url: '/api/inventory/receipts', payload: receiptBody() });
    expect(created.statusCode).toBe(201);
    expect(receipts.create.mock.calls[0]![0]).not.toHaveProperty('bill');
    expect(created.json()).not.toHaveProperty('bill');
    expect(created.json().lines[0]).not.toHaveProperty('bill_shares');
    expect(created.json().lines[0]).not.toHaveProperty('cost');
    expect(created.json().lines[0].amount).toBe('200.000000');
    const forbidden = await app.inject({ method: 'POST', url: '/api/inventory/receipts', payload: receiptBody(zero) });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ error: 'FORBIDDEN' });
    expect(receipts.create).toHaveBeenCalledTimes(1);
    const list = await app.inject({ method: 'GET', url: '/api/inventory/receipts' });
    expect(list.json()[0]).not.toHaveProperty('gr_number');
    expect(list.json()[0]).not.toHaveProperty('bill_total');
    expect((await app.inject({ method: 'GET', url: '/api/inventory/purchase-bills' })).statusCode).toBe(403);
  });

  it('with purchase.view (no item.cost.view): the bill and shares, no cost; an early bill check refuses before the repository', async () => {
    const { app, receipts } = setup(keeper([...KEEPER_CODES, 'purchase.view']));
    const created = await app.inject({ method: 'POST', url: '/api/inventory/receipts', payload: receiptBody(zero) });
    expect(created.json().bill.gr_number).toBe('GR-000001');
    // Mahir 4.4 (contract 5): the landed share is a cost figure, item.cost.view only.
    expect(created.json().lines[0].bill_shares).toEqual({ discount_share: '0.00', tax_share: '0.00', charges_share: '0.00' });
    expect(created.json().lines[0]).not.toHaveProperty('cost');
    const bad = await app.inject({ method: 'POST', url: '/api/inventory/receipts', payload: receiptBody({ ...zero, amount_paid: '5' }) });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ error: 'INVALID_BILL', reason: 'PARTS_NOT_EQUAL' });
    expect(receipts.create).toHaveBeenCalledTimes(1);
    expect((await app.inject({ method: 'GET', url: '/api/inventory/receipts' })).json()[0]).toMatchObject({ gr_number: 'GR-000001', payment_status: 'UNPAID' });
  });

  it('Owner: everything; the bills list summary header', async () => {
    const { app, bills } = setup(owner);
    expect((await app.inject({ method: 'GET', url: `/api/inventory/receipts/${saved.id}` })).json()).toEqual(saved);
    const listed = await app.inject({ method: 'GET', url: '/api/inventory/purchase-bills?summary=true&supplier_id=' + ids.supplier });
    expect(listed.statusCode).toBe(200);
    expect(JSON.parse(String(listed.headers['x-purchase-bill-summary']))).toEqual({ month_total: '0.00', we_owe: '0.00', without_files: 0 });
    // Mahir 4.4 (contract 5): we_owe only with supplier.balance.view.
    const { app: other } = setup(keeper([...KEEPER_CODES, 'purchase.view']));
    const plain = await other.inject({ method: 'GET', url: '/api/inventory/purchase-bills?summary=true' });
    expect(JSON.parse(String(plain.headers['x-purchase-bill-summary']))).toEqual({ month_total: '0.00', without_files: 0 });
    expect(bills.summary.mock.calls[0]![0]).toEqual({ supplier_id: ids.supplier });
  });
});

describe('bill file routes without a database', () => {
  let dir = '';
  beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), 'itp-bill-unit-')); });
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  it('no folder configured: upload and read answer 503 BILL_FILE_STORAGE_UNAVAILABLE; the rest of the API works', async () => {
    const { app, bills } = setup(owner);
    await app.ready();
    const up = await app.inject({ method: 'POST', url: `/api/inventory/purchase-bills/${BILL_ID}/files`, payload: Buffer.from('%PDF-1.4 %%EOF'),
      headers: { 'content-type': 'application/pdf', 'idempotency-key': 'k1' } });
    expect(up.statusCode).toBe(503);
    expect(up.json().error).toBe('BILL_FILE_STORAGE_UNAVAILABLE');
    expect((await app.inject({ method: 'GET', url: `/api/inventory/purchase-bills/${BILL_ID}/files/${BILL_ID}` })).statusCode).toBe(503);
    expect(bills.addFile).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'GET', url: '/api/inventory/purchase-bills' })).statusCode).toBe(200);
  });

  it('the hourly rate per user: 429 BILL_FILE_RATE_LIMITED with Retry-After; the unknown bill is 404 after the checks', async () => {
    const { app } = setup(owner, { dir, ratePerHour: 1, freeBytes: async () => 1e12 });
    await app.ready();
    const post = () => app.inject({ method: 'POST', url: `/api/inventory/purchase-bills/${BILL_ID}/files`, payload: Buffer.from('%PDF-1.4\n%%EOF\n'),
      headers: { 'content-type': 'application/pdf', 'idempotency-key': 'k1' } });
    const first = await post();
    expect(first.statusCode).toBe(404);
    expect(first.json().error).toBe('PURCHASE_BILL_NOT_FOUND');
    const second = await post();
    expect(second.statusCode).toBe(429);
    expect(second.headers['retry-after']).toBe('60');
    expect(second.json().error).toBe('BILL_FILE_RATE_LIMITED');
    expect(billFilesRuntimeOf(app)!.limits.state).toEqual({ inFlight: 0, users: 0 });
  });

  it('health details (Owner) show the bill files state, integrity and uploads in flight', async () => {
    const { app } = setup(owner, { dir, freeBytes: async () => 1e12 }, true);
    const details = (await app.inject({ method: 'GET', url: '/api/health/details' })).json();
    expect(details.bill_files).toEqual({ storage: 'ok', integrity: { mismatches: 0, last_file_id: null, last_at: null }, uploads: { in_flight: 0, users: 0 } });
    const missing = setup(owner, undefined, true);
    expect((await missing.app.inject({ method: 'GET', url: '/api/health/details' })).json().bill_files.storage).toBe('missing');
  });
});

describe('BILL_FILES_* settings and the folder checks (5.5)', () => {
  it('defaults, overrides, and refusals (relative folder, bad number, above the database ceiling)', () => {
    expect(loadBillFilesConfig({})).toMatchObject({ dir: null, maxBytes: 5_242_880, ratePerHour: 60, maxConcurrent: 2, minFreeBytes: 5_368_709_120 });
    expect(loadBillFilesConfig({ BILL_FILES_DIR: '/srv/bills', BILL_FILES_RATE_PER_HOUR: '10', BILL_FILES_MAX_BYTES: '' }))
      .toMatchObject({ dir: '/srv/bills', ratePerHour: 10, maxBytes: 5_242_880 });
    expect(() => loadBillFilesConfig({ BILL_FILES_DIR: 'bills' })).toThrow(FileConfigError);
    expect(() => loadBillFilesConfig({ BILL_FILES_MAX_CONCURRENT: '0' })).toThrow(FileConfigError);
    expect(() => loadBillFilesConfig({ BILL_FILES_RATE_PER_HOUR: 'many' })).toThrow(FileConfigError);
    expect(() => loadBillFilesConfig({ BILL_FILES_MAX_BYTES: '5242881' })).toThrow(/database ceiling/);
  });

  it('folder states: missing, not a folder, a link, inside the project or the frontend build, ok; stored paths are checked', async () => {
    const base = await mkdtemp(join(tmpdir(), 'itp-bill-dir-'));
    try {
      const opts = { extensions: ['jpg', 'png', 'webp', 'pdf'] };
      expect(await new FileStorage(null, opts).check()).toBe('missing');
      expect(await new FileStorage(join(base, 'none'), opts).check()).toBe('missing');
      const real = join(base, 'real');
      await mkdir(real);
      await symlink(real, join(base, 'link'));
      expect(await new FileStorage(join(base, 'link'), opts).check()).toBe('unsafe');
      expect(await new FileStorage(resolve('.'), opts).check()).toBe('unsafe');
      expect(await new FileStorage(real, { ...opts, frontendDist: base }).check()).toBe('unsafe');
      const storage = new FileStorage(real, opts);
      expect(await storage.check()).toBe('ok');
      const id = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
      await storage.write(`2026/12/${id}.pdf`, Buffer.from('%PDF-1.4\n%%EOF'));
      expect((await storage.read(`2026/12/${id}.pdf`))!.toString()).toContain('%%EOF');
      await expect(storage.write(`2026/12/${id}.pdf`, Buffer.from('again'))).rejects.toThrow();
      await expect(storage.write(`2026/12/${id}.exe`, Buffer.from('x'))).rejects.toThrow(/Invalid file storage path/);
      await expect(storage.read(`../${id}.pdf`)).rejects.toThrow(/Invalid file storage path/);
      expect(() => new FileStorage(real, { extensions: ['p.f'] })).toThrow();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

describe('PDF container check', () => {
  it('needs %PDF- at the start and %%EOF in the last 1 KiB', () => {
    expect(isPdf(Buffer.from('%PDF-1.7\nbody\n%%EOF\n'))).toBe(true);
    expect(isPdf(Buffer.from('%PDF-1.7\nbody\n'))).toBe(false);
    expect(isPdf(Buffer.concat([Buffer.from('%PDF-1.7\n%%EOF'), Buffer.alloc(1025, 0x20)]))).toBe(false);
    expect(isPdf(Buffer.from('PDF-1.7 %%EOF'))).toBe(false);
    expect(startsLikePdf(Buffer.from('%PDF-'))).toBe(true);
    expect(startsLikePdf(Buffer.from('%PD'))).toBe(false);
  });
});
