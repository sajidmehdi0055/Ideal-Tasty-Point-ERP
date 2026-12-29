import { describe, expect, it } from 'vitest';
import type { AuthContext } from '../../src/auth/context.js';
import { VarianceService } from '../../src/inventory/application/variance-service.js';
import { STOCK_MOVEMENT_TYPES } from '../../src/inventory/domain/stock.js';
import { STOCK_REPORT_COLUMNS } from '../../src/inventory/domain/stock-reports.js';
import { dailyVarianceQuerySchema, itemVarianceQuerySchema, VARIANCE_COLUMNS, type VarianceColumn } from '../../src/inventory/domain/variance.js';
import { varianceColumnSql } from '../../src/inventory/persistence/pg-variance-repository.js';

/** Mahir slice 6.6 without a database (docs/engineering/mahir-6.6-daily-variance-contract.md V-5, V-10, V-11, 4). */
const ID = '00000000-0000-4000-8000-0000000000a1';
const ctx = (permissions: string[], role = 'MANAGER'): AuthContext => ({ userId: 'u-1', role, branchId: 'branch-1', permissions: new Set(permissions) });
const BOTH = ctx(['count.finalise', 'item.cost.view']);
const service = new VarianceService(undefined, () => new Date('2026-12-25T18:30:00Z')); // 23:30 in Karachi
const refusal = async (work: Promise<unknown>) => work.then(() => 'ok', (error: { status?: number; code?: string; issues?: { path: string[] }[]; message: string }) =>
  error.issues ? error.issues[0]!.path.join('.') : error.code ?? error.message);

describe('the columns (V-5)', () => {
  it('every 6.2 column, and so every ledger type, is in exactly one variance column', () => {
    expect(Object.values(VARIANCE_COLUMNS).flat().sort()).toEqual(STOCK_REPORT_COLUMNS.filter(c => c !== 'opening' && c !== 'closing').sort());
    const columnsOf = (type: string) => (Object.keys(VARIANCE_COLUMNS) as VarianceColumn[]).filter(column => varianceColumnSql(column).includes(`'${type}'`));
    const expected: Record<string, VarianceColumn[]> = {
      RECEIPT: ['came_in'], PRODUCTION_OUTPUT: ['came_in'], PRODUCTION_REVERSAL: ['came_in'], TRANSFER_IN: ['came_in'],
      PURCHASE_RETURN: ['went_out'], TRANSFER_OUT: ['went_out'], TRANSFER_RETURN: ['went_out'], TRANSFER_EXCESS_OUT: ['went_out'],
      PRODUCTION_INPUT: ['went_out'], PRODUCTION_INPUT_REVERSAL: ['went_out'], WASTAGE: ['wasted'], SALE: ['recipe'], SALE_REVERSAL: ['recipe'],
      // By their sign: up = in, down = out.
      ADJUSTMENT: ['came_in', 'went_out'], OPENING: ['came_in', 'went_out'],
    };
    expect(Object.fromEntries(STOCK_MOVEMENT_TYPES.map(type => [type, columnsOf(type)]))).toEqual(expected);
  });
});

describe('queries (4)', () => {
  it('strict: only the named parameters, valid days and ids', () => {
    expect(dailyVarianceQuerySchema.parse({ day: '2026-12-24', location_id: ID.toUpperCase(), count_type: 'DAILY', show: 'SHORT', search: ' moz ' }))
      .toEqual({ day: '2026-12-24', location_id: ID, count_type: 'DAILY', show: 'SHORT', search: 'moz' });
    for (const bad of [{}, { day: '2026-02-30' }, { day: '2026-12-24', count_type: 'ALL' }, { day: '2026-12-24', show: 'ALL' }, { day: '2026-12-24', branch_id: 'x' },
      { day: '2026-12-24', location_id: 'x' }]) expect(dailyVarianceQuerySchema.safeParse(bad).success).toBe(false);
    const range = { item_id: ID, location_id: ID, date_from: '2026-12-01', date_to: '2026-12-24' };
    expect(itemVarianceQuerySchema.safeParse(range).success).toBe(true);
    for (const bad of [{ ...range, date_from: '2026-12-25' }, { ...range, item_id: undefined }, { ...range, location_id: undefined }, { ...range, show: 'SHORT' }]) {
      expect(itemVarianceQuerySchema.safeParse(bad).success).toBe(false);
    }
  });

  it('both rights before anything is read; not after today (Karachi); at most 31 days', async () => {
    const day = { day: '2026-12-25' };
    const range = { item_id: ID, location_id: ID, date_from: '2026-11-25', date_to: '2026-12-25' };
    for (const auth of [ctx([]), ctx(['count.finalise']), ctx(['item.cost.view', 'stock.view', 'count.enter'])]) {
      expect(await refusal(service.daily(auth, day))).toBe('FORBIDDEN');
      expect(await refusal(service.dailyCsv(auth, day))).toBe('FORBIDDEN');
      expect(await refusal(service.item(auth, range))).toBe('FORBIDDEN');
      expect(await refusal(service.itemCsv(auth, range))).toBe('FORBIDDEN');
    }
    expect(await refusal(service.daily(BOTH, { day: '2026-12-26' }))).toBe('day');
    expect(await refusal(service.item(BOTH, { ...range, date_to: '2026-12-26' }))).toBe('date_to');
    expect(await refusal(service.item(BOTH, { ...range, date_from: '2026-11-24' }))).toBe('RANGE_TOO_LONG');
    // 31 days ending today pass the rules (then the read needs a database).
    expect(await refusal(service.item(BOTH, range))).toMatch(/database pool/);
    expect(await refusal(service.daily(BOTH, day))).toMatch(/database pool/);
  });
});
