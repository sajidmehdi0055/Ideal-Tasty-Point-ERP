import type { PurchaseDemandLine, PurchaseDemandSummary, PurchaseDemandView } from '../types';

export const T = '2026-12-17T06:00:00Z';

export function demandLine(id: string, overrides: Partial<PurchaseDemandLine> = {}): PurchaseDemandLine {
  return {
    id,
    line_no: 1,
    item: { id: `item-${id}`, item_code: `IT-${id}`, item_name: `Item ${id}`, base_uom: 'KG' },
    brand: null,
    pack: null,
    quantity: '25.000000',
    unit_label: 'kg',
    quantity_base: '25.000000',
    note: null,
    ordered_base: '0',
    rejected_base: '0',
    open_base: '25.000000',
    rejections: [],
    links: [],
    ...overrides,
  };
}

export const OIL_LINE = demandLine('oil', {
  line_no: 2,
  item: { id: 'item-oil', item_code: 'CO-001', item_name: 'Cooking oil', base_uom: 'LITER' },
  brand: { id: 'brand-dalda', name: 'Dalda' },
  pack: { id: 'pack-oil-tin', pack_uom_name: 'Tin', conversion_factor: '16.000000' },
  quantity: '4.000000',
  unit_label: 'Tin',
  quantity_base: '64.000000',
  open_base: '64.000000',
  open_packs: '4.000000',
  levels: { store_stock: '20.000000', reorder_qty: '48.000000', suggested_qty: '44.000000' },
  last_supplier: { id: 'sup-1', name: 'Al-Rehman Traders' },
  last_pack: {
    brand_id: 'brand-dalda',
    brand_name: 'Dalda',
    pack_variant_id: 'pack-oil-tin',
    pack_uom_name: 'Tin',
    conversion_factor: '16.000000',
    active: true,
  },
  last_rate: '5400.000000',
});

export const CHICKEN_LINE = demandLine('chicken', {
  line_no: 1,
  item: { id: 'item-chicken', item_code: 'CH-001', item_name: 'Chicken (boneless)', base_uom: 'KG' },
  note: 'Weekend',
  last_supplier: { id: 'sup-2', name: 'Karachi Meat Co' },
});

export const KETCHUP_REJECTED = demandLine('ketchup', {
  line_no: 3,
  item: { id: 'item-ketchup', item_code: 'TK-001', item_name: 'Tomato ketchup', base_uom: 'PCS' },
  quantity: '12.000000',
  unit_label: 'pcs',
  quantity_base: '12.000000',
  rejected_base: '12.000000',
  open_base: '0',
  rejections: [{ quantity_base: '12.000000', reason: 'Abhi 8 bottle kaafi', by_name: 'Bilal Khan', at: T }],
});

export function demand(overrides: Partial<PurchaseDemandView> = {}): PurchaseDemandView {
  return {
    id: 'dm-30',
    demand_number: 'DM-000030',
    status: 'OPEN',
    location: { id: 'loc-main', name: 'Main Store' },
    needed_by: null,
    note: null,
    created_by: 'user-store_keeper',
    created_by_name: 'Asad Ali',
    created_role: 'STORE_KEEPER',
    created_at: T,
    lines: [CHICKEN_LINE, OIL_LINE, KETCHUP_REJECTED],
    ...overrides,
  };
}

export function summary(id: string, overrides: Partial<PurchaseDemandSummary> = {}): PurchaseDemandSummary {
  return {
    id,
    demand_number: `DM-0000${id}`,
    created_at: T,
    created_by_name: 'Asad Ali',
    created_role: 'STORE_KEEPER',
    location_name: 'Main Store',
    line_count: 5,
    status: 'OPEN',
    ordered_lines: 0,
    rejected_lines: 0,
    open_lines: 5,
    po_numbers: [],
    ...overrides,
  };
}
