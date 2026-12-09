import type { StockLocation } from '../../types';
import type { Requisition, RequisitionLine, RequisitionSummary } from '../types';

const T = '2026-12-09T05:00:00.000Z';
const loc = (id: string, name: string, type: StockLocation['location_type'], parent: string | null = null, active = true): StockLocation => ({
  id, branch_id: 'branch-main', name, location_type: type, parent_id: parent, active, created_at: T, updated_at: T,
});

export const MAIN_STORE = loc('loc-main', 'Main Store', 'STORE');
export const STORE_FREEZER = loc('loc-f1', 'Freezer 1', 'FREEZER', 'loc-main');
/** The fake Kitchen user's kitchen (test/auth.tsx). */
export const UPPER = loc('loc-upper-kitchen', 'Upper Kitchen', 'KITCHEN');
export const UPPER_FREEZER = loc('loc-upper-freezer', 'Upper Freezer', 'FREEZER', 'loc-upper-kitchen');
export const LOWER = loc('loc-lower', 'Lower Kitchen', 'KITCHEN');
export const CLOSED_KITCHEN = loc('loc-closed', 'Old Kitchen', 'KITCHEN', null, false);
export const DEMAND_LOCATIONS = [MAIN_STORE, STORE_FREEZER, UPPER, UPPER_FREEZER, LOWER, CLOSED_KITCHEN];

export function demandLine(no: number, itemId: string, name: string, overrides: Partial<RequisitionLine> = {}): RequisitionLine {
  return {
    id: `line-${no}`,
    line_no: no,
    item_id: itemId,
    item_code: `IT-00${no}`,
    item_name: name,
    base_uom: 'KG',
    requested_quantity: '20.000000',
    note: null,
    approval_state: 'NOT_NEEDED',
    approved_quantity: null,
    decision_reason: null,
    decided_by: null,
    decided_by_name: null,
    decided_at: null,
    allowed_quantity: '20.000000',
    sent_quantity: '0.000000',
    closed_quantity: '0.000000',
    closed: false,
    close_reason: null,
    can_send_quantity: '20.000000',
    open_quantity: '20.000000',
    ...overrides,
  };
}

/** REQ-000007: onion ready (20), chicken waiting (12), ghee approved lower (4 of 6). */
export const DEMAND: Requisition = {
  id: 'req-7',
  requisition_number: 'REQ-000007',
  branch_id: 'branch-main',
  kitchen_location_id: UPPER.id,
  kitchen_location_name: UPPER.name,
  needed_by: '2026-12-10T01:00:00.000Z',
  note: 'Dinner rush',
  status: 'OPEN',
  status_reason: null,
  created_by: 'user-kitchen',
  created_by_name: 'Upper Kitchen Login',
  created_at: T,
  updated_at: T,
  lines: [
    demandLine(1, 'item-onion', 'Onion'),
    demandLine(2, 'item-chicken', 'Chicken', {
      requested_quantity: '12.000000', approval_state: 'WAITING', allowed_quantity: '0.000000', can_send_quantity: '0.000000', open_quantity: '12.000000',
    }),
    demandLine(3, 'item-ghee', 'Ghee', {
      requested_quantity: '6.000000', approval_state: 'APPROVED', approved_quantity: '4.000000', decision_reason: 'Only 4 today',
      allowed_quantity: '4.000000', can_send_quantity: '4.000000', open_quantity: '4.000000',
    }),
  ],
  transfers: [],
};

export function summary(id: string, number: string, overrides: Partial<RequisitionSummary> = {}): RequisitionSummary {
  return {
    id,
    requisition_number: number,
    kitchen_location_id: UPPER.id,
    kitchen_location_name: UPPER.name,
    needed_by: null,
    status: 'OPEN',
    line_count: 2,
    lines_waiting: 0,
    lines_ready: 0,
    created_by: 'user-kitchen',
    created_by_name: 'Upper Kitchen Login',
    created_at: T,
    updated_at: T,
    ...overrides,
  };
}

export const SUMMARIES: RequisitionSummary[] = [
  summary('req-7', 'REQ-000007', { lines_waiting: 1, lines_ready: 2, line_count: 3 }),
  summary('req-6', 'REQ-000006', { status: 'PARTLY_SENT', lines_ready: 1, kitchen_location_id: LOWER.id, kitchen_location_name: LOWER.name }),
  summary('req-5', 'REQ-000005', { status: 'SENT' }),
  summary('req-4', 'REQ-000004', { status: 'CANCELLED' }),
];
