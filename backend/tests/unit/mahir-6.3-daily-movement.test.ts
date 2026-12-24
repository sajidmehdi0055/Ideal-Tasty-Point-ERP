import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { StockReportService } from '../../src/inventory/application/stock-report-service.js';
import { karachiToday } from '../../src/platform/text/karachi-date.js';
import { dailyMovementQuerySchema, dayMovementQuerySchema } from '../../src/inventory/domain/stock-reports.js';
import { COLUMN_SQL } from '../../src/inventory/persistence/pg-stock-report-repository.js';
import { databaseRefusal } from '../../src/inventory/persistence/stock-snapshot.js';

/* Mahir 6.3 (docs/engineering/mahir-6.3-daily-movement-contract.md 2, 4): strict queries, limits, permissions, days. */
const ITEM = '00000000-0000-4000-8000-000000000001';
const ok = (schema: { safeParse: (value: unknown) => { success: boolean } }, query: Record<string, string>) => schema.safeParse(query).success;
const context = (permissions: string[]) => ({ userId: 'u', role: 'OWNER', branchId: 'b', permissions: new Set(permissions) });
/** No pool: every refusal below happens before the database would be asked. */
const service = new StockReportService(undefined, () => new Date('2026-12-20T19:30:00Z')); // 21 Dec, 00:30 in Karachi

describe('Daily movement queries', () => {
  it('item view: item and a range of at most 366 days in order; group DAY / WEEK / MONTH; nothing else', () => {
    expect(ok(dailyMovementQuerySchema, { item_id: ITEM, date_from: '2025-12-21', date_to: '2026-12-21' })).toBe(true);
    expect(ok(dailyMovementQuerySchema, { item_id: ITEM, date_from: '2025-12-20', date_to: '2026-12-21' })).toBe(false);
    expect(ok(dailyMovementQuerySchema, { item_id: ITEM, date_from: '2026-12-02', date_to: '2026-12-01' })).toBe(false);
    for (const group of ['DAY', 'WEEK', 'MONTH']) expect(ok(dailyMovementQuerySchema, { item_id: ITEM, date_from: '2026-12-01', date_to: '2026-12-01', group })).toBe(true);
    expect(ok(dailyMovementQuerySchema, { item_id: ITEM, date_from: '2026-12-01', date_to: '2026-12-01', group: 'YEAR' })).toBe(false);
    expect(ok(dailyMovementQuerySchema, { date_from: '2026-12-01', date_to: '2026-12-01' })).toBe(false);
    expect(ok(dailyMovementQuerySchema, { item_id: 'x', date_from: '2026-12-01', date_to: '2026-12-01' })).toBe(false);
    expect(ok(dailyMovementQuerySchema, { item_id: ITEM, date_from: '2026-12-01', date_to: '2026-12-01', view: 'ITEM' })).toBe(false);
  });

  it('day view: one valid day; location, category, search; nothing else', () => {
    expect(ok(dayMovementQuerySchema, { day: '2026-12-21', location_id: ITEM, category_id: ITEM, search: 'oil' })).toBe(true);
    expect(ok(dayMovementQuerySchema, { day: '2026-02-30' })).toBe(false);
    expect(ok(dayMovementQuerySchema, {})).toBe(false);
    expect(ok(dayMovementQuerySchema, { day: '2026-12-21', date_to: '2026-12-21' })).toBe(false);
  });

  it('days are Karachi calendar days; a day after today is refused before any read', async () => {
    expect(karachiToday(new Date('2026-12-20T18:59:59Z'))).toBe('2026-12-20');
    expect(karachiToday(new Date('2026-12-20T19:00:00Z'))).toBe('2026-12-21');
    const all = context(['stock.view', 'item.cost.view']);
    await expect(service.dayMovement(all, { day: '2026-12-22' })).rejects.toBeInstanceOf(ZodError);
    await expect(service.dailyMovement(all, { item_id: ITEM, date_from: '2026-12-21', date_to: '2026-12-22' })).rejects.toBeInstanceOf(ZodError);
  });

  it('stock.view and item.cost.view are both needed (403)', async () => {
    for (const permissions of [['stock.view'], ['item.cost.view']]) {
      await expect(service.dayMovement(context(permissions), { day: '2026-12-20' })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
      await expect(service.dailyMovementCsv(context(permissions), { item_id: ITEM, date_from: '2026-12-20', date_to: '2026-12-20' })).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
    }
  });

  it('reuses the 6.2 column sums unchanged (range start = $2)', () => {
    expect(Object.keys(COLUMN_SQL)).toEqual(['purchase', 'production', 'transfer_in', 'adjust_in', 'purchase_return', 'transfer_out', 'production_used', 'sold', 'wasted', 'adjust_out']);
    for (const sql of Object.values(COLUMN_SQL)) expect(sql).toContain('sm.created_at >= $2');
  });

  it('stock:snapshot runs only on a *_test / *_demo database, or the one named exactly (Security review NOTE 5)', () => {
    expect(databaseRefusal('erp_test', undefined)).toBeNull();
    expect(databaseRefusal('itp_demo', undefined)).toBeNull();
    expect(databaseRefusal('erp_local', undefined)).toMatch(/--database-name/);
    expect(databaseRefusal('erp_test_b63', undefined)).toMatch(/not a \*_test or \*_demo/);
    expect(databaseRefusal('erp_local', 'erp_local')).toBeNull();
    expect(databaseRefusal('erp_local', 'erp_test')).toMatch(/not the one named/);
    expect(databaseRefusal('itp_test', 'erp_local')).toMatch(/not the one named/);
  });
});
