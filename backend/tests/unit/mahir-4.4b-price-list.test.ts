import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { hashPassword } from '../../src/identity/crypto/password.js';
import { requestHash } from '../../src/platform/idempotency/idempotency.js';
import { csvFile } from '../../src/platform/text/csv.js';
import {
  PRICE_CSV_COLUMNS, priceCells, supplierPriceInForceQuerySchema, supplierPriceInputSchema, supplierPriceListQuerySchema, type PriceRow,
} from '../../src/inventory/domain/supplier-price.js';
import { rateComparisonCells, rateComparisonCsvColumns, rateComparisonQuerySchema } from '../../src/inventory/domain/purchase-record.js';
import { mapPriceGuard } from '../../src/inventory/persistence/pg-supplier-price-repository.js';
import { addUser, identityApp } from './helpers/identity-app.js';

/**
 * Mahir parity slice 4.4 Part B (docs/engineering/mahir-4.4b-price-list-contract.md 4, 6) without a database: request
 * schemas, the guards' messages, the CSV cells, and over HTTP the Idempotency-Key, the permission order and what reaches
 * the repository (the agreed rate in the comparison only with supplier.price.view).
 */
const SUPPLIER = '1e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const PACK = '2e8a523b-6a0f-4a5f-9a43-1f7d2b6c9e10';
const base = { supplier_id: SUPPLIER, pack_variant_id: PACK, rate: '120.5', start_date: '2026-12-21', expected_version: 0 };
const apps: FastifyInstance[] = [];
let passwordHash = '';
beforeAll(async () => { passwordHash = await hashPassword('good-password-1'); });
afterEach(async () => { await Promise.all(apps.splice(0).map(app => app.close())); });

describe('requests (4)', () => {
  it('a rate: strict; rate a positive decimal string or null (stop); a real date; a whole expected version; note 1 – 500', () => {
    const ok = (extra: object) => supplierPriceInputSchema.safeParse({ ...base, ...extra }).success;
    expect(ok({})).toBe(true);
    expect(ok({ rate: null, note: 'Stopped by supplier' })).toBe(true);
    for (const rate of ['0', '-1', '1.1234567', '1e3', 120, undefined]) expect({ rate, ok: ok({ rate }) }).toEqual({ rate, ok: false });
    for (const start_date of ['2026-02-30', '21-12-2026', '']) expect(ok({ start_date })).toBe(false);
    for (const expected_version of [-1, 1.5, '0']) expect(ok({ expected_version })).toBe(false);
    expect(ok({ note: ' ' })).toBe(false);
    expect(ok({ note: 'x'.repeat(501) })).toBe(false);
    expect(ok({ item_id: PACK })).toBe(false);
    expect(supplierPriceInputSchema.safeParse({ ...base, supplier_id: 'x' }).success).toBe(false);
  });

  it('list view defaults to TODAY; in-force takes 1 – 100 ids once each; the comparison takes the two dates', () => {
    expect(supplierPriceListQuerySchema.parse({})).toEqual({ view: 'TODAY' });
    expect(supplierPriceListQuerySchema.safeParse({ view: 'OLD' }).success).toBe(false);
    expect(supplierPriceInForceQuerySchema.parse({ supplier_id: SUPPLIER, pack_variant_id: `${PACK},${PACK.toUpperCase()}` }).pack_variant_id).toEqual([PACK]);
    expect(supplierPriceInForceQuerySchema.safeParse({ supplier_id: SUPPLIER, pack_variant_id: Array(101).fill(0).map(() => randomUUID()).join(',') }).success).toBe(false);
    expect(supplierPriceInForceQuerySchema.safeParse({ supplier_id: SUPPLIER, pack_variant_id: '' }).success).toBe(false);
    const q = { item_id: SUPPLIER, brand_id: SUPPLIER, pack_variant_id: PACK };
    expect(rateComparisonQuerySchema.safeParse({ ...q, date_from: '2026-12-01', date_to: '2026-12-21' }).success).toBe(true);
    expect(rateComparisonQuerySchema.safeParse({ ...q, date_from: '2026-13-01' }).success).toBe(false);
  });

  it('the guards: a known prefix becomes its API error without the raw text; anything else stays an unexpected error', () => {
    const raised = (message: string, code = 'P0001') => Object.assign(new Error(message), { code });
    expect(mapPriceGuard(raised('SUPPLIER_PRICE_CHANGED: the rate was changed meanwhile (version 7 now)')))
      .toMatchObject({ status: 409, code: 'SUPPLIER_PRICE_CHANGED', details: { current_version: 7 } });
    expect(mapPriceGuard(raised('SUPPLIER_PRICE_DATE_IN_PAST: raw'))).toMatchObject({ status: 400, code: 'INVALID_SUPPLIER_PRICE', details: { reason: 'DATE_IN_PAST' } });
    expect(mapPriceGuard(raised('SUPPLIER_PRICE_DATE_TOO_FAR: raw'))).toMatchObject({ status: 400, details: { reason: 'DATE_TOO_FAR' } });
    expect(mapPriceGuard(raised('SUPPLIER_PRICE_OWNER_MANAGER_ONLY: raw'))).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    for (const [prefix, status] of [['PACK_VARIANT_NOT_FOUND', 404], ['SUPPLIER_INACTIVE', 409], ['PACK_INACTIVE', 409], ['SUPPLIER_PRICE_NOT_IN_FORCE', 409]] as const) {
      const mapped = mapPriceGuard(raised(`${prefix}: raw text`));
      expect(mapped).toMatchObject({ status, code: prefix });
      expect(String(mapped)).not.toContain('raw text');
    }
    for (const other of [raised('Something else'), raised('SUPPLIER_INACTIVE: x', '23505'), new Error('x')]) expect(mapPriceGuard(other)).toBe(other);
  });

  it('CSV cells: a stop says so; rates and differences are plain numbers; no agreed column without the code', () => {
    const row: PriceRow = {
      id: PACK, supplier: { id: SUPPLIER, name: '=Metro', active: true }, item: { id: PACK, code: 'ITM-1', name: 'Oil' },
      pack: { id: PACK, brand: { id: PACK, name: 'Dalda' }, uom_name: 'Tin', conversion_factor: '16.000000' }, version_no: 2, current_version: 2,
      kind: 'STOP', rate: null, start_date: '2026-12-21', end_date: null, state: 'IN_FORCE', upcoming: null, last_bill: { rate: '5.000000', date: '2026-12-21' },
      difference: null, note: null, created: { name: 'Owner', role: 'OWNER', at: '2026-12-21T05:00:00.000Z' },
    };
    expect(csvFile(PRICE_CSV_COLUMNS, [priceCells(row)]).split('\r\n')[1]).toBe("ITM-1,Oil,'=Metro,Dalda,Tin,16.000000,Stopped,2026-12-21,2026-12-21,5.000000,,In force,2,");
    const entry = { supplier_id: SUPPLIER, supplier_name: 'Metro', purchase_count: 0, latest_rate: null, average_rate: null, min_rate: null, max_rate: null,
      last_purchase_date: null, agreed_rate: '22.000000' };
    expect(rateComparisonCsvColumns(false)).not.toContain('Agreed rate');
    expect(rateComparisonCells(entry, true).length).toBe(rateComparisonCsvColumns(true).length);
    expect(csvFile(rateComparisonCsvColumns(false), [rateComparisonCells(entry, false)]).split('\r\n')[1]).toBe('Metro,,,,,0,');
  });
});

describe('over HTTP without a database', () => {
  it('a write needs Idempotency-Key; the body hash is stable; an Accountant cannot write; the comparison asks for the agreed rate only with the code', async () => {
    const ctx = identityApp();
    apps.push(ctx.app);
    addUser(ctx.repository, passwordHash, { username: 'ali.accounts', role: 'ACCOUNTANT' });
    addUser(ctx.repository, passwordHash, { username: 'owner.one' });
    addUser(ctx.repository, passwordHash, { username: 'cash.one', role: 'CASHIER' });
    const login = async (username: string) => {
      const response = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: 'good-password-1' } });
      return { authorization: `Bearer ${response.json().access_token}` };
    };
    const [owner, accountant, cashier] = [await login('owner.one'), await login('ali.accounts'), await login('cash.one')];
    const save = ctx.repositories.supplierPriceRepository.save;
    const post = (headers: Record<string, string>, payload: object) => ctx.app.inject({ method: 'POST', url: '/api/inventory/supplier-prices', headers, payload });
    for (const key of [undefined, 'has space']) {
      expect((await post({ ...owner, ...(key ? { 'idempotency-key': key } : {}) }, base)).json()).toMatchObject({ error: 'INVALID_IDEMPOTENCY_KEY' });
    }
    expect((await post({ ...accountant, 'idempotency-key': 'k1' }, base)).statusCode).toBe(403);
    expect((await post({ ...owner, 'idempotency-key': 'k1' }, { ...base, rate: 5 })).json().error).toBe('VALIDATION_ERROR');
    expect(save).not.toHaveBeenCalled();
    vi.mocked(save).mockResolvedValue({ current_version: 1 } as never);
    expect((await post({ ...owner, 'idempotency-key': 'k1' }, base)).statusCode).toBe(201);
    expect(vi.mocked(save).mock.calls[0]![1]).toEqual({ key: 'k1', hash: requestHash('POST /api/inventory/supplier-prices', base) });
    expect((await ctx.app.inject({ method: 'GET', url: '/api/inventory/supplier-prices', headers: cashier })).statusCode).toBe(403);

    const compare = ctx.repositories.purchaseRecordRepository.getRateComparison;
    vi.mocked(compare).mockResolvedValue({ supplier_breakdown: [] } as never);
    const q = `item_id=${SUPPLIER}&brand_id=${SUPPLIER}&pack_variant_id=${PACK}`;
    const range = await ctx.app.inject({ method: 'GET', url: `/api/inventory/purchases/rate-comparison?${q}&date_from=2026-12-21&date_to=2026-12-20`, headers: owner });
    expect(range.json().error).toBe('INVALID_DATE_RANGE');
    expect(compare).not.toHaveBeenCalled();
    await ctx.app.inject({ method: 'GET', url: `/api/inventory/purchases/rate-comparison?${q}`, headers: owner });
    expect(vi.mocked(compare).mock.calls.at(-1)![2]).toBe(true);
  });
});

