import type { PriceHistory, PriceRow } from '../types';

/* Mahir 4.4 Part B test data: the rows of the picture PriceList. */

const WHO = { name: 'Bilal Khan', role: 'MANAGER', at: '2026-12-01T05:00:00Z' };
const pack = (id: string, brand: string, uom: string, factor: string) => ({ id, brand: { id: `b-${brand}`, name: brand }, uom_name: uom, conversion_factor: factor });

export function priceRow(id: string, overrides: Partial<PriceRow> = {}): PriceRow {
  return {
    id,
    supplier: { id: 'sup-karachi', name: 'Karachi Poultry', active: true },
    item: { id: 'item-boneless', code: 'ITM-000011', name: 'Chicken boneless' },
    pack: pack('pv-boneless', 'Generic', 'kg', '1.000000'),
    version_no: 1,
    current_version: 1,
    kind: 'RATE',
    rate: '860.000000',
    start_date: '2026-12-01',
    end_date: null,
    state: 'IN_FORCE',
    upcoming: null,
    last_bill: { rate: '900.000000', date: '2026-12-18' },
    difference: '40.000000',
    note: null,
    created: WHO,
    ...overrides,
  };
}

export const BONELESS = priceRow('p-boneless');
export const WHOLE = priceRow('p-whole', {
  item: { id: 'item-whole', code: 'ITM-000012', name: 'Chicken whole' },
  pack: pack('pv-whole', 'Generic', 'kg', '1.000000'),
  rate: '520.000000',
  last_bill: { rate: '520.000000', date: '2026-12-17' },
  difference: '0.000000',
});
export const OIL = priceRow('p-oil', {
  supplier: { id: 'sup-bismillah', name: 'Bismillah Grocers', active: true },
  item: { id: 'item-oil', code: 'ITM-000021', name: 'Cooking oil' },
  pack: pack('pv-oil', 'Dalda', 'ltr tin', '16.000000'),
  rate: '8050.000000',
  start_date: '2026-12-10',
  last_bill: { rate: '8050.000000', date: '2026-12-12' },
  difference: '0.000000',
});
export const MAIDA = priceRow('p-maida', {
  supplier: { id: 'sup-bismillah', name: 'Bismillah Grocers', active: true },
  item: { id: 'item-maida', code: 'ITM-000031', name: 'Maida' },
  pack: pack('pv-maida', 'Sunridge', 'kg bag', '50.000000'),
  version_no: 2,
  current_version: 3,
  rate: '5900.000000',
  start_date: '2026-11-15',
  upcoming: { rate: '6000.000000', start_date: '2027-01-01' },
  last_bill: { rate: '5800.000000', date: '2026-12-02' },
  difference: '-100.000000',
});
export const CHEESE = priceRow('p-cheese', {
  supplier: { id: 'sup-madina', name: 'Al-Madina Dairy', active: true },
  item: { id: 'item-cheese', code: 'ITM-000041', name: 'Mozzarella cheese' },
  pack: pack('pv-cheese', 'Adams', 'kg block', '2.000000'),
  rate: '2960.000000',
  last_bill: null,
  difference: null,
});
export const ROWS = [BONELESS, WHOLE, OIL, MAIDA, CHEESE];

export function history(row: PriceRow, versions: PriceRow[] = [row]): PriceHistory {
  return {
    supplier: row.supplier,
    item: row.item,
    pack: row.pack,
    current_version: row.current_version,
    in_force_today: row.rate ? { rate: row.rate, start_date: row.start_date } : null,
    versions,
  };
}
