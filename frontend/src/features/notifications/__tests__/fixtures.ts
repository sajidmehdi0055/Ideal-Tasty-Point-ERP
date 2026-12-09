import type { Requisition } from '../../stock/demands/types';
import { DEMAND, demandLine } from '../../stock/demands/__tests__/fixtures';
import type { Notification } from '../types';

const T = '2026-12-10T03:10:01.120Z';

/** An open approval notification for REQ-000007 naming the given waiting lines. */
export function approvalNotification(overrides: Partial<Notification> = {}, lineIds = ['line-1', 'line-2']): Notification {
  return {
    id: 'n-1',
    seq: 11,
    event_type: 'requisition.approval_needed',
    kind: 'ACTION',
    title: 'Approval needed: REQ-000007 (Upper Kitchen)',
    body: `${lineIds.length} items waiting · by Upper Kitchen Login`,
    link: '/stock/demands/req-7',
    actions: ['APPROVE', 'REJECT'],
    entity_type: 'REQUISITION',
    entity_id: 'req-7',
    payload: {
      requisition_number: 'REQ-000007',
      kitchen_name: 'Upper Kitchen',
      waiting_count: lineIds.length,
      waiting_lines: lineIds.map((id, i) => ({ line_id: id, item_code: `IT-00${i + 1}`, item_name: i === 0 ? 'Chicken' : 'Mutton', requested_quantity: '12', unit: 'KG' })),
    },
    occurrences: 1,
    escalation_step: 0,
    created_at: T,
    updated_at: T,
    read_at: null,
    acted_at: null,
    resolved_at: null,
    resolution: null,
    ...overrides,
  };
}

export function infoNotification(overrides: Partial<Notification> = {}): Notification {
  return {
    ...approvalNotification(),
    id: 'n-info',
    seq: 5,
    event_type: 'stock.went_negative',
    kind: 'INFO',
    title: 'Below zero: Ghee at Main Store',
    body: 'IT-009 · through TRF-000311',
    link: '/stock/negative',
    actions: [],
    entity_type: 'STOCK_POSITION',
    entity_id: 'item-ghee',
    payload: { item_code: 'IT-009', item_name: 'Ghee', location_name: 'Main Store', document_number: 'TRF-000311' },
    ...overrides,
  };
}

/** REQ-000007 with lines 1 and 2 waiting (Chicken 12, Mutton 12), or the given states. */
export function demandWaiting(waiting = ['line-1', 'line-2'], overrides: Partial<Requisition> = {}): Requisition {
  return {
    ...DEMAND,
    status: 'OPEN',
    lines: [
      demandLine(1, 'item-chicken', 'Chicken', { approval_state: waiting.includes('line-1') ? 'WAITING' : 'APPROVED', requested_quantity: '12.000000', can_send_quantity: '0.000000' }),
      demandLine(2, 'item-mutton', 'Mutton', { approval_state: waiting.includes('line-2') ? 'WAITING' : 'APPROVED', requested_quantity: '12.000000', can_send_quantity: '0.000000' }),
      demandLine(3, 'item-rice', 'Rice', { approval_state: waiting.includes('line-3') ? 'WAITING' : 'NOT_NEEDED' }),
    ],
    ...overrides,
  };
}
