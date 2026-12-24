import { karachiToday } from '../../../../lib/format';
import { json, type RouteHandler } from '../../../catalog-settings/__tests__/fetch-routes';
import { LOCATIONS } from '../../wastage/__tests__/fixtures';
import type { AdjustmentDocument, AdjustmentLine, AdjustmentLineRow, AdjustmentReason, AdjustmentSummary } from '../types';

/* Mahir 4.6 fixtures (docs/engineering/mahir-4.6-adjustment-contract.md 5): the API mocked from the contract. */

export { LOCATIONS };
export const TODAY = karachiToday();
const AT = new Date().toISOString();
export const BASE = '/api/inventory/stock-adjustments';

function reason(id: string, name: string, direction: AdjustmentReason['direction'], extra: Partial<AdjustmentReason> = {}): AdjustmentReason {
  return { id, name, direction, note_required: false, active: true, sort_order: 0, seeded: true, used_count: 0, ...extra };
}
export const R_COUNT_DOWN = reason('r-count-down', 'Ginti mein kam nikla', 'DOWN', { used_count: 11 });
export const R_STAFF = reason('r-staff', 'Staff ka khana', 'DOWN', { used_count: 4 });
export const R_RETURNED = reason('r-returned', 'Wapas aaya', 'UP', { used_count: 3 });
export const R_FOUND = reason('r-found', 'Purana maal mil gaya', 'UP');
export const R_OTHER = reason('r-other', 'Doosri wajah', 'BOTH', { note_required: true, used_count: 2, can_close: false });
export const R_CLOSED = reason('r-closed', 'Owner ka istemal', 'DOWN', { active: false });
/** `include_closed=true`. */
export const ALL_REASONS = [R_COUNT_DOWN, R_STAFF, R_RETURNED, R_FOUND, R_OTHER, R_CLOSED];
export const OPEN_REASONS = ALL_REASONS.filter(entry => entry.active);

export const OWNER = { id: 'user-owner', name: 'Imran Ahmed', role: 'OWNER' };
export const KEEPER = { id: 'user-store_keeper', name: 'Asad Ali', role: 'STORE_KEEPER' };

export function line(overrides: Partial<AdjustmentLine> = {}): AdjustmentLine {
  return {
    line_no: 1, item: { id: 'item-rice', code: 'RM-001', name: 'Basmati rice' }, unit: 'KG', base_unit: 'KG', direction: 'DOWN', quantity: '4.000000', quantity_base: '4.000000',
    reason: { id: R_COUNT_DOWN.id, name: R_COUNT_DOWN.name }, note: null, value: '1240.00', value_estimated: false, balance_after: '114.000000',
    ...overrides,
  };
}

/** A posted document as an Owner with every permission sees it. */
export function posted(overrides: Partial<AdjustmentDocument> = {}): AdjustmentDocument {
  return {
    id: 'a29', number: 'ADJ-000029', status: 'POSTED', location: { id: 'loc-store', name: 'Main Store' }, created_at: AT, business_date: TODAY, created_by: OWNER,
    decision: { decided_by: OWNER, decided_at: AT, reason: null }, can_decide: false,
    lines: [line(), line({ line_no: 2, item: { id: 'item-oil', code: 'CO-001', name: 'Cooking oil' }, unit: 'LITER', base_unit: 'LITER', quantity: '1.500000', quantity_base: '1.500000', reason: { id: R_STAFF.id, name: R_STAFF.name }, note: 'Fryer bharna', value: '1665.00', balance_after: '40.500000' })],
    total_down: '2905.00', total_up: '0.00',
    ...overrides,
  };
}

/** A waiting document written by the Store Keeper: today's cost marked estimated, no balance after. */
export function pending(overrides: Partial<AdjustmentDocument> = {}): AdjustmentDocument {
  const waiting = line({ reason: { id: R_OTHER.id, name: R_OTHER.name }, note: 'Chuhon ne kaata', value: '3600.00', value_estimated: true });
  delete waiting.balance_after;
  return {
    id: 'a30', number: 'ADJ-000030', status: 'PENDING', location: { id: 'loc-store', name: 'Main Store' }, created_at: AT, business_date: TODAY, created_by: KEEPER, decision: null, can_decide: true,
    lines: [waiting],
    total_down: '3600.00', total_up: '0.00',
    ...overrides,
  };
}

export const REJECTED = pending({
  id: 'a27', number: 'ADJ-000027', status: 'REJECTED', decision: { decided_by: OWNER, decided_at: AT, reason: 'tasveer bhejo' }, can_decide: false,
});

/** Without `item.cost.view` and `stock.view` the server leaves every optional figure out; such a login decides nothing. */
export function bare(document: AdjustmentDocument): AdjustmentDocument {
  const copy: AdjustmentDocument = { ...document, can_decide: false, lines: document.lines.map(entry => ({ ...entry })) };
  delete copy.total_down;
  delete copy.total_up;
  for (const entry of copy.lines) {
    delete entry.value;
    delete entry.value_estimated;
    delete entry.balance_after;
    delete entry.stock_now;
    delete entry.stock_after;
  }
  return copy;
}

export function lineRow(overrides: Partial<AdjustmentLineRow> = {}): AdjustmentLineRow {
  return {
    id: 'l1', document: { id: 'a29', number: 'ADJ-000029', status: 'POSTED', line_no: 1 }, at: AT, business_date: TODAY, location: { id: 'loc-store', name: 'Main Store' },
    item: { id: 'item-rice', code: 'RM-001', name: 'Basmati rice' }, unit: 'KG', base_unit: 'KG', direction: 'DOWN', quantity: '4.000000', quantity_base: '4.000000',
    reason: { id: R_COUNT_DOWN.id, name: R_COUNT_DOWN.name }, reason_text: null, note: null, value: '1240.00', value_estimated: false, balance_after: '114.000000',
    ...overrides,
  };
}
/** D-8: an old free-text ledger row is not a document. */
export const OLD_ROW = lineRow({ id: 'old-1', document: null, reason: null, reason_text: 'Spilled tin', direction: 'UP', value: null });

export const SUMMARY: AdjustmentSummary = {
  pending_count: 2,
  month: { down: { lines: 14, value: '18450.00' }, up: { lines: 5, value: '3120.00' } },
  by_reason: [
    { reason_id: R_COUNT_DOWN.id, name: R_COUNT_DOWN.name, direction: 'DOWN', lines: 6, quantity_by_unit: [{ unit: 'KG', quantity: '12.500000' }, { unit: 'LITER', quantity: '3.000000' }], value: '8140.00', previous_month_value: '6920.00' },
    { reason_id: R_RETURNED.id, name: R_RETURNED.name, direction: 'UP', lines: 3, quantity_by_unit: [{ unit: 'PCS', quantity: '6.000000' }], value: '1780.00', previous_month_value: null },
    { reason_id: null, name: 'Purani entry', direction: 'DOWN', lines: 1, quantity_by_unit: [], value: null, previous_month_value: null },
  ],
};
export const SUMMARY_BARE: AdjustmentSummary = {
  pending_count: 2,
  month: { down: { lines: 14 }, up: { lines: 5 } },
  by_reason: SUMMARY.by_reason.map(row => ({ reason_id: row.reason_id, name: row.name, direction: row.direction, lines: row.lines, quantity_by_unit: row.quantity_by_unit })),
};

export const ITEMS = [
  { id: 'item-rice', item_code: 'RM-001', item_name: 'Basmati rice', primary_item_type: 'RAW_MATERIAL', base_uom: 'KG', active: true },
  { id: 'item-oil', item_code: 'CO-001', item_name: 'Cooking oil', primary_item_type: 'RAW_MATERIAL', base_uom: 'LITER', active: true },
];

/** Every route the screens read, overridable per test. */
export function adjustmentRoutes(overrides: Record<string, RouteHandler> = {}): Record<string, RouteHandler> {
  return {
    [`GET ${BASE}`]: () => json([pending(), posted(), REJECTED]),
    [`GET ${BASE}/lines`]: () => json([lineRow(), OLD_ROW]),
    [`GET ${BASE}/summary`]: () => json(SUMMARY),
    [`GET ${BASE}/reasons`]: ({ url }) => json(url.searchParams.get('include_closed') === 'true' ? ALL_REASONS : OPEN_REASONS),
    [`GET ${BASE}/a30`]: () => json(pending({ lines: [{ ...pending().lines[0]!, stock_now: '3.000000', stock_after: '-1.000000' }] })),
    [`GET ${BASE}/a29`]: () => json(posted()),
    'GET /api/inventory/locations': () => json(LOCATIONS),
    'GET /api/inventory/items': () => json(ITEMS),
    'GET /api/inventory/stock/balances': ({ url }) => json(url.searchParams.get('item_id') === 'item-rice' ? [{ item_id: 'item-rice', item_code: 'RM-001', item_name: 'Basmati rice', base_uom: 'KG', location_id: url.searchParams.get('location_id'), location_name: 'x', quantity: '118.000000' }] : []),
    'GET /api/inventory/pack-variants': () => json([]),
    'GET /api/inventory/brands': () => json([]),
    'GET /api/inventory/uoms': () => json([]),
    ...overrides,
  };
}
