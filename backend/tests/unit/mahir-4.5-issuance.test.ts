import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '../../src/auth/context.js';
import { IssuanceService } from '../../src/inventory/application/issuance-service.js';
import { StockTransferService } from '../../src/inventory/application/stock-transfer-service.js';
import type { StockTransferRepository } from '../../src/inventory/application/stock-transfer-repository.js';
import {
  DEPARTMENT_STOCK_COLUMN_TYPES, DEPARTMENT_STOCK_TYPES, karachiToday, resolveDayRange, stationCategoryPutSchema,
} from '../../src/inventory/domain/issuance.js';
import { STOCK_MOVEMENT_TYPES } from '../../src/inventory/domain/stock.js';
import { departmentStockSql } from '../../src/inventory/persistence/department-stock-sql.js';
import { withRoleDefaults } from '../helpers/role-defaults.js';

/* Mahir 4.5 (docs/engineering/mahir-4.5-issuance-contract.md 2, 4). The real numbers are in the PostgreSQL test. */
const ctx = (role: string, extra: Partial<AuthContext> = {}): AuthContext => withRoleDefaults({ userId: `${role}-1`, role, branchId: 'b1', ...extra });
const error = async (work: Promise<unknown>) => work.then(() => null, (e: { status?: number; code?: string }) => [e.status, e.code]);
const NOW = new Date('2026-12-22T19:30:00Z'); // 23 December, 00:30 in Karachi

describe('Department stock mapping (contract 2)', () => {
  it('every ledger type in exactly one column; the builder names each once, for one location', () => {
    expect([...DEPARTMENT_STOCK_TYPES].sort()).toEqual([...STOCK_MOVEMENT_TYPES].sort());
    expect(new Set(DEPARTMENT_STOCK_TYPES).size).toBe(DEPARTMENT_STOCK_TYPES.length);
    const sql = departmentStockSql({ location: '$1', dateFrom: '$2', dateTo: '$3' });
    for (const type of STOCK_MOVEMENT_TYPES) expect([type, sql.split(`'${type}'`).length - 1]).toEqual([type, 1]);
    expect(sql).toContain('sm.location_id = $1::uuid');
    expect(sql).toContain("AT TIME ZONE 'Asia/Karachi'");
    expect(Object.keys(DEPARTMENT_STOCK_COLUMN_TYPES)).toEqual(['opening', 'received', 'sold', 'production_used', 'wastage', 'sent_on', 'adjusted']);
  });
});

describe('Dates (contract 4)', () => {
  it('today is the Karachi day; ranges in order, not after today, at most 366 days, else DATE_RANGE_INVALID', () => {
    const today = karachiToday(NOW);
    expect(today).toBe('2026-12-23');
    expect(resolveDayRange({}, today, true)).toEqual({ date_from: today, date_to: today });
    expect(resolveDayRange({ date_to: '2026-12-20' }, today, true)).toEqual({ date_from: '2026-12-20', date_to: '2026-12-20' });
    expect(resolveDayRange({ date_from: '2026-12-01' }, today, true)).toEqual({ date_from: '2026-12-01', date_to: today });
    expect(resolveDayRange({}, today, false)).toEqual({ date_from: null, date_to: null });
    expect(resolveDayRange({ date_from: '2025-12-23', date_to: today }, today, true).date_from).toBe('2025-12-23');
    for (const query of [{ date_to: '2026-12-24' }, { date_from: '2026-12-24' }, { date_from: '2026-12-10', date_to: '2026-12-09' },
      { date_from: '2025-12-22', date_to: today }]) {
      expect(() => resolveDayRange(query, today, false)).toThrow(expect.objectContaining({ status: 400, code: 'DATE_RANGE_INVALID' }));
    }
  });
});

describe('Rights (contract 5) before any read', () => {
  const service = new IssuanceService(undefined, () => NOW);

  it('Mera stock: only a STATION with its department; Department ka stock: stock.view; setup: pos.setup', async () => {
    for (const role of ['OWNER', 'MANAGER', 'KITCHEN', 'STORE_KEEPER']) expect(await error(service.stationStock(ctx(role), {}))).toEqual([403, 'STATION_ONLY']);
    expect(await error(service.stationStock(ctx('STATION', { posDepartmentId: null }), {}))).toEqual([403, 'STATION_ONLY']);
    expect(await error(service.stationStock({ ...ctx('STATION', { posDepartmentId: 'd1' }), permissions: new Set() }, {}))).toEqual([403, 'FORBIDDEN']);
    expect(await error(service.stationStock(null, {}))).toEqual([401, 'UNAUTHENTICATED']);
    expect(await error(service.departmentStock({ ...ctx('STORE_KEEPER'), permissions: new Set(['transfer.view']) }, { location_id: '3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10' }))).toEqual([403, 'FORBIDDEN']);
    for (const role of ['STORE_KEEPER', 'KITCHEN', 'STATION']) {
      expect(await error(service.stationCategories({ ...ctx(role), permissions: new Set(['stock.view']) }, '3b1e8a52-6a0f-4a5f-9a43-1f7d2b6c9e10')))
        .toEqual([403, 'FORBIDDEN']);
    }
    expect(await error(service.stationCategories(ctx('OWNER'), 'nope'))).toEqual([404, 'POS_DEPARTMENT_NOT_FOUND']);
  });

  it('setup body: 0 … 200 unique ids and the version shown', () => {
    const id = (n: number) => `3b1e8a52-6a0f-4a5f-9a43-${String(n).padStart(12, '0')}`;
    expect(stationCategoryPutSchema.safeParse({ version_no: 0, category_ids: [] }).success).toBe(true);
    expect(stationCategoryPutSchema.safeParse({ version_no: 3, category_ids: Array.from({ length: 200 }, (_, i) => id(i)) }).success).toBe(true);
    expect(stationCategoryPutSchema.safeParse({ version_no: 3, category_ids: Array.from({ length: 201 }, (_, i) => id(i)) }).success).toBe(false);
    expect(stationCategoryPutSchema.safeParse({ version_no: 3, category_ids: [id(1), id(1)] }).success).toBe(false);
    expect(stationCategoryPutSchema.safeParse({ version_no: 1.5, category_ids: [] }).success).toBe(false);
    expect(stationCategoryPutSchema.safeParse({ category_ids: [] }).success).toBe(false);
  });
});

describe('Transfer views (contract 4.1)', () => {
  it('per item / pair default to today (Karachi); the list stays open; transfer.view first', async () => {
    const byItem = vi.fn<NonNullable<StockTransferRepository['byItem']>>().mockResolvedValue([]);
    const list = vi.fn<StockTransferRepository['list']>().mockResolvedValue({ rows: [], next_cursor: null });
    const repository = { byItem, byPair: vi.fn().mockResolvedValue([]), list } as unknown as StockTransferRepository;
    const service = new StockTransferService(repository, () => NOW);
    await service.byItem({}, ctx('OWNER'));
    expect(byItem.mock.calls[0]![0]).toEqual({ date_from: '2026-12-23', date_to: '2026-12-23' });
    await service.list({}, ctx('OWNER'));
    expect(list.mock.calls[0]![0]).toEqual({});
    expect(await error(service.byPair({}, { ...ctx('STATION', { posDepartmentId: 'd1' }), permissions: new Set() }))).toEqual([403, 'FORBIDDEN']);
    expect(await error(service.byItem({ date_from: '2026-12-24' }, ctx('OWNER')))).toEqual([400, 'DATE_RANGE_INVALID']);
    const csv = await service.exportCsv({ view: 'pair' }, ctx('OWNER'));
    expect(csv).toEqual({ filename: 'transfers-by-pair.csv', body: '\ufefffrom,to,transfers,in_transit,received,cancelled,in_transit_lines\r\n' });
  });
});
