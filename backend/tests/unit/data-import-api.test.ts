import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import type { AuthContext } from '../../src/auth/context.js';
import { AppError } from '../../src/errors.js';
import type { ImportBatch, ImportRepository, ImportTransaction } from '../../src/data-import/application/import-repository.js';
import type { ImportSnapshot } from '../../src/data-import/domain/kinds.js';
import { effectivePermissions } from '../../src/identity/domain/permissions.js';
import type { BrandRepository } from '../../src/inventory/application/brand-repository.js';
import type { StockLocationRepository } from '../../src/inventory/application/stock-location-repository.js';
import type { StockLocation } from '../../src/inventory/domain/stock-location.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

const owner: AuthContext = withRoleDefaults({ userId: 'owner-1', role: 'OWNER', branchId: 'branch-a' });
const manager: AuthContext = withRoleDefaults({ userId: 'manager-1', role: 'MANAGER', branchId: 'branch-a' });
const keeper: AuthContext = withRoleDefaults({ userId: 'keeper-1', role: 'STORE_KEEPER', branchId: 'branch-a' });
const MAIN_STORE = '00000000-0000-4000-8000-000000000030';

const snapshot: ImportSnapshot = {
  brands: [{ id: '00000000-0000-4000-8000-000000000010', name: 'Generic / No Brand', active: true }],
  locations: [{ id: MAIN_STORE, name: 'Main Store', location_type: 'STORE', parent_id: null, active: true }],
};

const apps: FastifyInstance[] = [];
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

function setup(auth: AuthContext | null = owner) {
  const batches: ImportBatch[] = [];
  const importRepository = {
    loadSnapshot: vi.fn<ImportRepository['loadSnapshot']>().mockResolvedValue(snapshot),
    inImportTransaction: vi.fn(<T>(work: (tx: ImportTransaction) => Promise<T>) => work({
      loadSnapshot: async () => snapshot,
      insertBatch: async (batch, ctx) => {
        const saved = { ...batch, id: `batch-${batches.length + 1}`, branch_id: ctx.branchId, actor_user_id: ctx.userId, created_at: '2026-12-09T10:00:00.000Z' };
        batches.push(saved);
        return saved;
      },
    })) as ImportRepository['inImportTransaction'],
  } satisfies ImportRepository;
  const brandRepository = {
    create: vi.fn<BrandRepository['create']>(async input => ({ ...input, id: 'b', active: true, created_at: '', updated_at: '' })),
    update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn<BrandRepository['findActiveByName']>().mockResolvedValue(null),
  } satisfies BrandRepository;
  let locationCount = 0;
  const stockLocationRepository = {
    create: vi.fn<StockLocationRepository['create']>(async (input, ctx) => {
      locationCount += 1;
      return { id: `00000000-0000-4000-9000-00000000000${locationCount}`, branch_id: ctx.branchId, name: input.name, location_type: input.location_type,
        parent_id: input.parent_id ?? null, active: true, created_at: '', updated_at: '' } satisfies StockLocation;
    }),
    update: vi.fn(), list: vi.fn(),
  } satisfies StockLocationRepository;
  const app = buildApp({
    repository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), get: vi.fn() },
    uomRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
    brandRepository,
    packVariantRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
    supplierRepository: { create: vi.fn(), update: vi.fn(), list: vi.fn(), findActiveByName: vi.fn() },
    purchaseRecordRepository: { create: vi.fn(), list: vi.fn(), getRateComparison: vi.fn() },
    stockLocationRepository,
    stockRepository: { createOpening: vi.fn(), createAdjustment: vi.fn(), listBalances: vi.fn(), listMovements: vi.fn(), listNegativeBalances: vi.fn() },
    goodsReceiptRepository: { create: vi.fn(), list: vi.fn(), get: vi.fn() },
    purchaseOrderRepository: { create: vi.fn(), update: vi.fn(), cancel: vi.fn(), close: vi.fn(), list: vi.fn(), get: vi.fn() },
    stockTransferRepository: { send: vi.fn(), receive: vi.fn(), cancel: vi.fn(), list: vi.fn(), get: vi.fn() },
    importRepository,
    authProvider: async () => auth,
  });
  apps.push(app);
  return { app, importRepository, brandRepository, stockLocationRepository, batches };
}

const BRANDS_CSV = 'name\nShahi Spices\nGeneric / No Brand\nShahi Spices\n';
const preview = (app: FastifyInstance, payload: unknown) => app.inject({ method: 'POST', url: '/api/admin/imports/preview', payload: payload as object });
const commit = (app: FastifyInstance, payload: unknown) => app.inject({ method: 'POST', url: '/api/admin/imports/commit', payload: payload as object });

async function checksumOf(app: FastifyInstance, kind: string, csv: string): Promise<string> {
  const response = await preview(app, { kind, file_name: `${kind}.csv`, csv });
  expect(response.statusCode).toBe(200);
  return response.json().checksum;
}

describe('data.import permission (ADR-0017 D-01, Owner only)', () => {
  it('is an Owner-only code that a Manager or Store Keeper can never hold', () => {
    expect(effectivePermissions('OWNER', [], [])).toContain('data.import');
    expect(effectivePermissions('MANAGER', ['data.import'], [{ code: 'data.import', effect: 'GRANT' }])).not.toContain('data.import');
    expect(effectivePermissions('STORE_KEEPER', ['data.import'], [{ code: 'data.import', effect: 'GRANT' }])).not.toContain('data.import');
  });

  it.each([['Manager', manager], ['Store Keeper', keeper]])('refuses a %s with 403 on preview and commit', async (_who, auth) => {
    const { app, importRepository, brandRepository } = setup(auth);
    for (const send of [preview, commit]) {
      const response = await send(app, { kind: 'brands', file_name: 'b.csv', csv: BRANDS_CSV, checksum: 'a'.repeat(64) });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ error: 'FORBIDDEN' });
    }
    expect(importRepository.loadSnapshot).not.toHaveBeenCalled();
    expect(importRepository.inImportTransaction).not.toHaveBeenCalled();
    expect(brandRepository.create).not.toHaveBeenCalled();
  });

  it('answers 401 without a valid context', async () => {
    const { app } = setup(null);
    expect((await preview(app, { kind: 'brands', file_name: 'b.csv', csv: BRANDS_CSV })).statusCode).toBe(401);
  });

  it('refuses a non-Owner before reading a large body', async () => {
    const { app } = setup(manager);
    const response = await preview(app, { kind: 'brands', file_name: 'b.csv', csv: 'x'.repeat(7 * 1024 * 1024) });
    expect(response.statusCode).toBe(403);
  });
});

describe('body limits', () => {
  it('accepts up to 6 MB on the import routes and checks the 5 MB file limit itself', async () => {
    const { app } = setup();
    const csv = `name\n${'x'.repeat(5 * 1024 * 1024)}\n`;
    const response = await preview(app, { kind: 'brands', file_name: 'big.csv', csv });
    expect(response.statusCode).toBe(413);
    expect(response.json()).toMatchObject({ error: 'IMPORT_FILE_TOO_LARGE', max_bytes: 5 * 1024 * 1024 });
  });

  it('refuses a body over 6 MB', async () => {
    const { app } = setup();
    const response = await preview(app, { kind: 'brands', file_name: 'big.csv', csv: 'x'.repeat(6 * 1024 * 1024 + 10) });
    expect(response.statusCode).toBe(413);
  });

  it('keeps the default 1 MB limit on other routes', async () => {
    const { app } = setup();
    const response = await app.inject({ method: 'POST', url: '/api/inventory/brands', payload: { name: 'x'.repeat(2 * 1024 * 1024) } });
    expect(response.statusCode).toBe(413);
  });
});

describe('POST /api/admin/imports/preview', () => {
  it('returns row statuses, counts, the file SHA-256 and a checksum, without internal data', async () => {
    const { app, importRepository } = setup();
    const response = await preview(app, { kind: 'brands', file_name: 'brands.csv', csv: BRANDS_CSV });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(importRepository.loadSnapshot).toHaveBeenCalledWith('brands', expect.objectContaining({ userId: 'owner-1' }));
    expect(body).toMatchObject({
      kind: 'brands', file_name: 'brands.csv', columns: ['name'],
      file_sha256: createHash('sha256').update(BRANDS_CSV, 'utf8').digest('hex'),
      summary: { total: 3, new: 1, already_exists: 1, duplicate_in_file: 1, possible_duplicate: 0, error: 0 },
    });
    expect(body.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(body.rows).toEqual([
      { row: 2, status: 'NEW', values: { name: 'Shahi Spices' }, issues: [] },
      { row: 3, status: 'ALREADY_EXISTS', values: { name: 'Generic / No Brand' }, issues: [{ field: 'name', message: 'Already exists: "Generic / No Brand"' }] },
      { row: 4, status: 'DUPLICATE_IN_FILE', values: { name: 'Shahi Spices' }, issues: [{ field: 'name', message: 'Same as row 2' }] },
    ]);
  });

  it.each([
    [{ kind: 'recipes', file_name: 'x.csv', csv: 'name\nx\n' }, 400, 'VALIDATION_ERROR'],
    [{ kind: 'brands', file_name: '', csv: 'name\nx\n' }, 400, 'VALIDATION_ERROR'],
    [{ kind: 'brands', file_name: 'x.csv', csv: 'name\nx\n', extra: 1 }, 400, 'VALIDATION_ERROR'],
    [{ kind: 'brands', file_name: 'x.csv', csv: 'title\nx\n' }, 400, 'IMPORT_UNKNOWN_COLUMNS'],
    [{ kind: 'units', file_name: 'x.csv', csv: 'name\nx\n' }, 400, 'IMPORT_MISSING_COLUMNS'],
    [{ kind: 'brands', file_name: 'x.csv', csv: 'name\n' }, 400, 'IMPORT_NO_ROWS'],
    [{ kind: 'brands', file_name: 'x.csv', csv: 'name\ncaf\uFFFD\n' }, 400, 'IMPORT_NOT_UTF8'],
    [{ kind: 'brands', file_name: 'x.csv', csv: 'name\n"open\n' }, 400, 'IMPORT_CSV_MALFORMED'],
  ])('refuses %j with %i %s', async (payload, status, code) => {
    const { app } = setup();
    const response = await preview(app, payload);
    expect(response.statusCode).toBe(status);
    expect(response.json().error).toBe(code);
  });
});

describe('POST /api/admin/imports/commit', () => {
  it('creates the NEW rows through the brand service and records the batch (201)', async () => {
    const { app, brandRepository, batches } = setup();
    const checksum = await checksumOf(app, 'brands', BRANDS_CSV);
    const response = await commit(app, { kind: 'brands', file_name: 'brands.csv', csv: BRANDS_CSV, checksum });
    expect(response.statusCode).toBe(201);
    expect(brandRepository.findActiveByName).toHaveBeenCalledWith('Shahi Spices');
    expect(brandRepository.create).toHaveBeenCalledTimes(1);
    expect(brandRepository.create).toHaveBeenCalledWith({ name: 'Shahi Spices' }, expect.objectContaining({ userId: 'owner-1', role: 'OWNER' }));
    expect(response.json()).toEqual({
      id: 'batch-1', kind: 'brands', file_name: 'brands.csv', file_sha256: createHash('sha256').update(BRANDS_CSV).digest('hex'),
      rows_total: 3, rows_new: 1, rows_skipped: 2, branch_id: 'branch-a', actor_user_id: 'owner-1', created_at: '2026-12-09T10:00:00.000Z',
    });
    expect(batches).toHaveLength(1);
  });

  it('answers 409 IMPORT_PREVIEW_STALE when the checksum does not match (other file or changed data)', async () => {
    const { app, brandRepository, batches } = setup();
    const checksum = await checksumOf(app, 'brands', BRANDS_CSV);
    const response = await commit(app, { kind: 'brands', file_name: 'brands.csv', csv: `${BRANDS_CSV}Another\n`, checksum });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('IMPORT_PREVIEW_STALE');
    expect(brandRepository.create).not.toHaveBeenCalled();
    expect(batches).toHaveLength(0);
  });

  it('answers 422 IMPORT_HAS_ERRORS with the row numbers and writes nothing', async () => {
    const { app, stockLocationRepository, batches } = setup();
    const csv = 'name,location_type,parent\nShop,STORE,\nBad,SHED,\n';
    const checksum = await checksumOf(app, 'locations', csv);
    const response = await commit(app, { kind: 'locations', file_name: 'l.csv', csv, checksum });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: 'IMPORT_HAS_ERRORS', rows: [3] });
    expect(stockLocationRepository.create).not.toHaveBeenCalled();
    expect(batches).toHaveLength(0);
  });

  it('needs every POSSIBLE_DUPLICATE confirmed, and accepts only those rows as confirmations', async () => {
    const { app, brandRepository } = setup();
    const csv = 'name\nGeneric No Brand\nNew One\n';
    const checksum = await checksumOf(app, 'brands', csv);
    const unconfirmed = await commit(app, { kind: 'brands', file_name: 'b.csv', csv, checksum });
    expect(unconfirmed.statusCode).toBe(422);
    expect(unconfirmed.json()).toMatchObject({ error: 'IMPORT_UNCONFIRMED_DUPLICATES', rows: [2] });
    const wrong = await commit(app, { kind: 'brands', file_name: 'b.csv', csv, checksum, confirmed_rows: [2, 3] });
    expect(wrong.json()).toMatchObject({ error: 'IMPORT_CONFIRMATION_INVALID', rows: [3] });
    expect(brandRepository.create).not.toHaveBeenCalled();
    const confirmed = await commit(app, { kind: 'brands', file_name: 'b.csv', csv, checksum, confirmed_rows: [2] });
    expect(confirmed.statusCode).toBe(201);
    expect(confirmed.json()).toMatchObject({ rows_new: 2, rows_skipped: 0 });
    expect(brandRepository.create.mock.calls.map(call => call[0].name)).toEqual(['Generic No Brand', 'New One']);
  });

  it('passes the id of a parent created earlier in the same file to its freezer', async () => {
    const { app, stockLocationRepository } = setup();
    const csv = 'name,location_type,parent\nSecond Store,STORE,\nSecond Freezer,FREEZER,Second Store\nMain Freezer,FREEZER,Main Store\n';
    const checksum = await checksumOf(app, 'locations', csv);
    expect((await commit(app, { kind: 'locations', file_name: 'l.csv', csv, checksum })).statusCode).toBe(201);
    expect(stockLocationRepository.create.mock.calls.map(call => call[0])).toEqual([
      { name: 'Second Store', location_type: 'STORE' },
      { name: 'Second Freezer', location_type: 'FREEZER', parent_id: '00000000-0000-4000-9000-000000000001' },
      { name: 'Main Freezer', location_type: 'FREEZER', parent_id: MAIN_STORE },
    ]);
  });

  it('turns a refusal by the service into 422 IMPORT_ROW_FAILED with the row, and records no batch', async () => {
    const { app, brandRepository, batches } = setup();
    brandRepository.create
      .mockResolvedValueOnce({ id: 'b1', name: 'A', active: true, created_at: '', updated_at: '' })
      .mockRejectedValueOnce(new AppError(409, 'DUPLICATE_BRAND_NAME', 'A brand with this name already exists'));
    const csv = 'name\nA\nB\nC\n';
    const checksum = await checksumOf(app, 'brands', csv);
    const response = await commit(app, { kind: 'brands', file_name: 'b.csv', csv, checksum });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: 'IMPORT_ROW_FAILED', row: 3, reason: 'DUPLICATE_BRAND_NAME' });
    expect(brandRepository.create).toHaveBeenCalledTimes(2);
    expect(batches).toHaveLength(0);
  });

  it('validates the commit body', async () => {
    const { app } = setup();
    for (const extra of [{}, { checksum: 'nope' }, { checksum: 'a'.repeat(64), confirmed_rows: [1] }, { checksum: 'a'.repeat(64), confirmed_rows: ['2'] }]) {
      const response = await commit(app, { kind: 'brands', file_name: 'b.csv', csv: BRANDS_CSV, ...extra });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('VALIDATION_ERROR');
    }
  });
});
