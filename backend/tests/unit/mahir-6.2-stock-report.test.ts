import { describe, expect, it } from 'vitest';
import { STOCK_MOVEMENT_TYPES } from '../../src/inventory/domain/stock.js';
import { stockReportQuerySchema } from '../../src/inventory/domain/stock-reports.js';
import { STOCK_REPORT_TYPES } from '../../src/inventory/persistence/pg-stock-report-repository.js';

/* Mahir 6.2 (docs/engineering/mahir-6.2-stock-report-contract.md D-2, D-6). */
describe('Stock report columns', () => {
  it('cover every ledger type once, so opening + in − out = closing', () => {
    expect([...STOCK_REPORT_TYPES].sort()).toEqual([...STOCK_MOVEMENT_TYPES].sort());
    expect(new Set(STOCK_REPORT_TYPES).size).toBe(STOCK_REPORT_TYPES.length);
  });

  it('the range is two calendar days in order, at most 366 days', () => {
    const ok = (query: Record<string, string>) => stockReportQuerySchema.safeParse(query).success;
    expect(ok({ date_from: '2026-01-01', date_to: '2026-12-31' })).toBe(true);
    expect(ok({ date_from: '2025-12-31', date_to: '2026-12-31' })).toBe(true);
    expect(ok({ date_from: '2025-12-30', date_to: '2026-12-31' })).toBe(false);
    expect(ok({ date_from: '2026-12-02', date_to: '2026-12-01' })).toBe(false);
    expect(ok({ date_from: '2026-12-01' })).toBe(false);
    expect(ok({ date_from: '2026-12-01', date_to: '2026-12-01', view: 'DAY' })).toBe(false);
  });
});
