import { karachiToday } from '../../../../lib/format';
import { json, type RouteHandler } from '../../../catalog-settings/__tests__/fetch-routes';
import { ITEMS_WITH_BATCH, listRow, ROW_LARGE } from '../../../recipes/__tests__/fixtures';
import type { StockLocation } from '../../types';
import type { WastageDetail, WastagePreview, WastageRow, WastageSummary } from '../types';

/* Mahir 5.5 fixtures (docs/engineering/mahir-5.5-wastage-contract.md 4): the API mocked from the contract. */

export const TODAY = karachiToday();
const AT = new Date().toISOString();

function location(id: string, name: string, type: StockLocation['location_type'], parent: string | null = null, active = true): StockLocation {
  return { id, branch_id: 'branch-main', name, location_type: type, parent_id: parent, active, created_at: AT, updated_at: AT };
}

export const LOCATIONS: StockLocation[] = [
  location('loc-store', 'Main Store', 'STORE'),
  location('loc-upper-kitchen', 'Upper Kitchen', 'KITCHEN'),
  location('loc-upper-freezer', 'Upper Freezer', 'FREEZER', 'loc-upper-kitchen'),
  location('loc-lower-kitchen', 'Lower Kitchen', 'KITCHEN'),
  location('loc-lower-freezer', 'Lower Freezer', 'FREEZER', 'loc-lower-kitchen'),
  location('loc-old', 'Old Store', 'STORE', null, false),
];

const OWNER = { id: 'user-owner', name: 'Imran Ahmed', role: 'OWNER' };
const KITCHEN = { id: 'user-kitchen', name: 'Upper Kitchen Login', role: 'KITCHEN' };

export function entryRow(overrides: Partial<WastageRow> = {}): WastageRow {
  return {
    source: 'ENTRY', id: 'w1', wastage_number: 'WST-000001', kind: 'RAW', status: 'PENDING', at: AT, business_date: TODAY,
    location: { id: 'loc-lower-kitchen', name: 'Lower Kitchen' }, department_name: null,
    item: { id: 'item-cheese', code: 'RM-010', name: 'Mozzarella cheese', name_ur: null, base_uom: 'KG' }, size: null, order_type: null,
    quantity: '2.000000', pack_label: null, quantity_base: '2.000000', reason: 'SPOILED', note: 'Fridge raat ko band raha', spare_reason: null, order_number: null,
    recorded_by: KITCHEN, decided_by: null, decided_at: null, decision_note: null, can_decide: true, value: '1100.00', value_is_estimate: true, live_version: '1',
    ...overrides,
  };
}

export const FOOD_ROW = entryRow({
  id: 'w2', wastage_number: 'WST-000002', kind: 'FOOD', status: 'APPROVED', item: null, size: { id: 'size-tikka-l', item_name: 'Tikka Pizza', size_name: 'Large' },
  order_type: 'DINE_IN', quantity: '2', quantity_base: null, reason: 'DROPPED', note: null, decided_by: OWNER, decided_at: AT, can_decide: false, value: '340.00', value_is_estimate: false,
});

export const SPARE_ROW: WastageRow = {
  source: 'SPARE', id: 'sp1', wastage_number: null, kind: null, status: 'SPARE', at: AT, business_date: TODAY, location: null, department_name: 'Pizza',
  item: null, size: { id: 'size-tikka-l', item_name: 'Pizza', size_name: 'Large' }, order_type: null, quantity: '1', pack_label: null, quantity_base: null,
  reason: null, note: null, spare_reason: 'Unused at day close', order_number: 45, recorded_by: null, decided_by: null, decided_at: null, decision_note: null, can_decide: false,
};

export function detailOf(row: WastageRow, overrides: Partial<WastageDetail> = {}): WastageDetail {
  return {
    ...row, recipe: null, unpriced_lines: 0,
    lines: [{ line_no: 1, item: { id: 'item-cheese', code: 'RM-010', name: 'Mozzarella cheese', base_uom: 'KG' }, quantity_base: '2.000000', stock_now: '5.000000', rate: '550.00', rate_source: 'PURCHASE', cost: '1100.00', covered_by_count: null }],
    ...overrides,
  };
}

export const SUMMARY: WastageSummary = { date: TODAY, entries_today: 7, pending_count: 2, top_reason_week: 'SPOILED', value_today: '3180.00' };

export const PREVIEW_RAW: WastagePreview = {
  recipe: null,
  lines: [{ item: { id: 'item-cheese', code: 'RM-010', name: 'Mozzarella cheese', base_uom: 'KG' }, quantity_base: '2.000000', stock_now: '1.500000', rate: '550.00', cost: '1100.00' }],
  total: '1100.00', unpriced_lines: 0,
};

export const PREVIEW_FOOD: WastagePreview = {
  recipe: { version_id: 'v-size-tikka-l', version_no: 3 },
  lines: [
    { item: { id: 'item-cheese', code: 'RM-010', name: 'Mozzarella cheese', base_uom: 'KG' }, quantity_base: '0.360000', stock_now: '5.000000', rate: '550.00', cost: '198.00' },
    { item: { id: 'item-dough', code: 'WIP-001', name: 'Dough ball', base_uom: 'PCS' }, quantity_base: '2.000000', stock_now: '40.000000', rate: null, cost: null },
  ],
  total: null, unpriced_lines: 1,
};

export const SIZE_ROWS = [ROW_LARGE, listRow({ ...ROW_LARGE.target, id: 'size-zinger', item_name: 'Zinger burger', name: 'Regular' })];

/** Every route the screen reads, overridable per test. */
export function wastageRoutes(overrides: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    'GET /api/inventory/wastage': () => json([entryRow(), FOOD_ROW, SPARE_ROW]),
    'GET /api/inventory/wastage/summary': () => json(SUMMARY),
    'GET /api/inventory/wastage/preview': ({ url }) => json(url.searchParams.get('kind') === 'FOOD' ? PREVIEW_FOOD : PREVIEW_RAW),
    'GET /api/inventory/wastage/w1': () => json(detailOf(entryRow())),
    'GET /api/inventory/locations': () => json(LOCATIONS),
    'GET /api/inventory/items': () => json(ITEMS_WITH_BATCH),
    'GET /api/inventory/recipes': () => json(SIZE_ROWS),
    'GET /api/inventory/pack-variants': () => json([]),
    'GET /api/inventory/brands': () => json([]),
    'GET /api/inventory/uoms': () => json([]),
    ...overrides,
  };
}
