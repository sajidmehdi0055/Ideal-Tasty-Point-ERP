import { describe, expect, it } from 'vitest';
import { purchaseReportQuerySchema } from '../../src/inventory/domain/stock-reports.js';

/* Mahir 6.7 (docs/engineering/mahir-6.7-purchase-reports-contract.md D-1, D-6, 2): the query of the Purchase reports. */
describe('Purchase reports query', () => {
  const ok = (query: Record<string, string>) => purchaseReportQuerySchema.safeParse(query).success;
  const range = { date_from: '2026-12-01', date_to: '2026-12-20' };

  it('a range of calendar days in order, at most 366 days', () => {
    expect(ok({ date_from: '2025-12-31', date_to: '2026-12-31' })).toBe(true);
    expect(ok({ date_from: '2025-12-30', date_to: '2026-12-31' })).toBe(false);
    expect(ok({ date_from: '2026-12-02', date_to: '2026-12-01' })).toBe(false);
    expect(ok({ date_from: '2026-12-01' })).toBe(false);
    expect(ok({ date_from: '2026-02-30', date_to: '2026-03-01' })).toBe(false);
  });

  it('the three views and the four filters; anything else is refused', () => {
    for (const view of ['ITEM', 'SUPPLIER', 'DATE']) expect(ok({ ...range, view })).toBe(true);
    expect(ok({ ...range, view: 'LOCATION' })).toBe(false);
    const id = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
    expect(ok({ ...range, supplier_id: id, location_id: id, category_id: id, search: 'Maida' })).toBe(true);
    expect(ok({ ...range, supplier_id: 'nope' })).toBe(false);
    expect(ok({ ...range, item_type: 'RAW_MATERIAL' })).toBe(false);
    expect(ok({ ...range, include_idle: 'true' })).toBe(false);
  });
});
